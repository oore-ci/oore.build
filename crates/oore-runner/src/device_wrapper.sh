#!/bin/sh
# Oore device step wrapper. POSIX sh; runs on the runner host or in a VM.
#   run <platform> <model> <os> <state-file> <capture-file> <stem> <command>
#   cleanup <state-file>
# The state file records the device as soon as it exists, so a canceled step
# can still remove it.

log() { printf '[oore-device] %s\n' "$*"; }
fail() { printf '[oore-device] %s\n' "$*" >&2; exit 1; }
state_value() { sed -n "s/^$1=//p" "$state" 2>/dev/null | head -n 1; }

android_sdk() {
  sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
  adb="$sdk/platform-tools/adb"
  [ -x "$adb" ] || adb=$(command -v adb 2>/dev/null || echo adb)
}

# Waits up to $1 seconds for process $2 to exit. Returns 1 on timeout.
wait_exit() {
  waited=0
  while kill -0 "$2" 2>/dev/null; do
    [ "$waited" -ge "$1" ] && return 1
    sleep 1
    waited=$((waited + 1))
  done
  return 0
}

cleanup() {
  [ -f "$state" ] || return 0
  case "$(state_value platform)" in
    ios)
      udid=$(state_value id)
      if [ -n "$udid" ]; then
        xcrun simctl shutdown "$udid" >/dev/null 2>&1
        xcrun simctl delete "$udid" >/dev/null 2>&1
      fi
      ;;
    android)
      android_sdk
      serial=$(state_value serial)
      pid=$(state_value pid)
      avd=$(state_value avd)
      avd_home=$(state_value avd_home)
      lock=$(state_value lock)
      # Only touch an emulator that is still ours: a stale state file can
      # name a port or pid that another build or process now uses.
      if [ -n "$serial" ] && [ -n "$avd" ] &&
        [ "$("$adb" -s "$serial" emu avd name 2>/dev/null | head -n 1 | tr -d '\r')" = "$avd" ]; then
        "$adb" -s "$serial" emu kill >/dev/null 2>&1
      fi
      if [ -n "$pid" ] && ps -p "$pid" -o command= 2>/dev/null | grep -q -- "-avd $avd "; then
        wait_exit 5 "$pid" || kill -9 "$pid" 2>/dev/null
      fi
      [ -n "$avd_home" ] && rm -rf "$avd_home"
      [ -n "$lock" ] && rmdir "$lock" 2>/dev/null
      ;;
  esac
  rm -f "$state"
  log "removed ${device_name:-the device}"
}

capture() {
  mkdir -p "$(dirname "$capture_file")"
  case "$platform" in
    ios) xcrun simctl io "$OORE_DEVICE_ID" screenshot "$capture_file" >/dev/null 2>&1 ;;
    android) "$adb" -s "$OORE_DEVICE_ID" exec-out screencap -p >"$capture_file" 2>/dev/null ;;
  esac
  if [ -s "$capture_file" ]; then
    log "saved a screenshot of the device: $capture_file"
  else
    rm -f "$capture_file"
  fi
}

ios_up() {
  command -v xcrun >/dev/null 2>&1 || fail "xcrun not found: install Xcode on the runner to run iOS simulator steps"
  # Lines look like: iOS 18.2 (18.2 - 22C150) - com.apple.CoreSimulator.SimRuntime.iOS-18-2
  # The highest version wins, whatever order simctl lists them in.
  runtime=$(xcrun simctl list runtimes | awk -v want="$os" '
    function newer(a, b,   x, y, i, n) {
      n = split(a, x, "."); split(b, y, ".")
      for (i = 1; i <= 3; i++) { if ((x[i] + 0) != (y[i] + 0)) return (x[i] + 0) > (y[i] + 0) }
      return 0
    }
    $1 == "iOS" && $0 !~ /unavailable/ {
      if (want == "" || $2 == want || index($2, want ".") == 1) {
        if (best == "" || newer($2, best)) { best = $2; id = $NF }
      }
    }
    END { if (id != "") print id " " best }')
  [ -n "$runtime" ] || fail "no iOS simulator runtime${os:+ for iOS $os} is installed: install one with xcodebuild -downloadPlatform iOS"
  runtime_version=${runtime#* }
  runtime=${runtime%% *}
  if [ -n "$model" ]; then
    candidates=$model
  else
    # Newest iPhones first, plain models (iPhone 16) before Pro, Plus and SE.
    types=$(xcrun simctl list devicetypes | sed -n 's/^\(iPhone [^(]*[^ (]\) *(com\.apple\..*/\1/p' | sed '1!G;h;$!d')
    candidates=$(printf '%s\n' "$types" | grep -E '^iPhone [0-9]+$'; printf '%s\n' "$types")
  fi
  udid=
  errors=
  old_ifs=$IFS
  IFS='
'
  for type in $candidates; do
    [ -n "$type" ] || continue
    if udid=$(xcrun simctl create "Oore $stem" "$type" "$runtime" 2>/tmp/oore-simctl-$$) && [ -n "$udid" ]; then
      # Recorded at once, so a cancel from here on still deletes it.
      printf 'platform=ios\nid=%s\n' "$udid" >"$state"
      device_type=$type
      break
    fi
    udid=
    errors=$(cat /tmp/oore-simctl-$$ 2>/dev/null)
  done
  IFS=$old_ifs
  rm -f /tmp/oore-simctl-$$
  if [ -z "$udid" ]; then
    [ -n "$errors" ] && printf '%s\n' "$errors" >&2
    fail "could not create ${model:-an iPhone} simulator on iOS $runtime_version: list device types with xcrun simctl list devicetypes"
  fi
  device_name="$device_type (iOS $runtime_version)"
  log "booting $device_name"
  xcrun simctl bootstatus "$udid" -b >/dev/null 2>&1 &
  boot_pid=$!
  wait_exit 600 "$boot_pid" || { kill "$boot_pid" 2>/dev/null; fail "the simulator did not boot within 10 minutes"; }
  wait "$boot_pid" || fail "the simulator did not boot"
  OORE_DEVICE_ID=$udid
}

android_up() {
  android_sdk
  emulator="$sdk/emulator/emulator"
  [ -x "$emulator" ] || fail "the Android emulator is not installed in $sdk: run sdkmanager emulator on the runner"
  [ -x "$adb" ] || command -v "$adb" >/dev/null 2>&1 || fail "adb not found: install platform-tools with sdkmanager"
  avdmanager="$sdk/cmdline-tools/latest/bin/avdmanager"
  sdkmanager="$sdk/cmdline-tools/latest/bin/sdkmanager"
  [ -x "$avdmanager" ] || avdmanager=$(command -v avdmanager 2>/dev/null)
  [ -x "$sdkmanager" ] || sdkmanager=$(command -v sdkmanager 2>/dev/null)
  [ -n "$avdmanager" ] || fail "avdmanager not found: install the Android command-line tools"
  case "$(uname -m)" in arm64 | aarch64) abi=arm64-v8a ;; *) abi=x86_64 ;; esac
  api=$os
  if [ -z "$api" ]; then
    api=$(ls "$sdk/system-images" 2>/dev/null | sed -n 's/^android-\([0-9][0-9.]*\)$/\1/p' | sort -t . -k 1,1n -k 2,2n | tail -n 1)
  fi
  image=
  if [ -n "$api" ]; then
    for tag in google_apis google_apis_playstore default; do
      if [ -f "$sdk/system-images/android-$api/$tag/$abi/system.img" ]; then
        image="system-images;android-$api;$tag;$abi"
        break
      fi
    done
  fi
  if [ -z "$image" ]; then
    api=${api:-36}
    image="system-images;android-$api;google_apis;$abi"
    [ -n "$sdkmanager" ] || fail "no Android $api system image is installed and sdkmanager was not found"
    log "installing $image (a one-time download of about 1.5 GB)"
    # Licenses are the operator's to accept, so a missing one fails here
    # with sdkmanager's own message.
    sdk_lock="${TMPDIR:-/tmp}/oore-sdkmanager.lock"
    tries=0
    until mkdir "$sdk_lock" 2>/dev/null; do
      [ "$tries" -ge 1800 ] && fail "another build has held the sdkmanager lock $sdk_lock for 30 minutes"
      sleep 1
      tries=$((tries + 1))
    done
    "$sdkmanager" --install "$image" </dev/null
    installed=$?
    rmdir "$sdk_lock"
    [ "$installed" -eq 0 ] || fail "could not install $image; if sdkmanager asked for a license, run sdkmanager --licenses on the runner once"
  fi
  avd="oore_$(printf '%s' "$stem" | tr -c 'A-Za-z0-9_' '_')_$$"
  avd_home="$(dirname "$state")/avd-$stem"
  rm -rf "$avd_home"
  mkdir -p "$avd_home"
  export ANDROID_AVD_HOME="$avd_home"
  profile=${model:-pixel_7}
  if ! output=$(echo no | "$avdmanager" create avd -n "$avd" -k "$image" -d "$profile" --force 2>&1); then
    rm -rf "$avd_home"
    printf '%s\n' "$output" | tail -n 20 >&2
    fail "could not create an emulator for $profile on $image: list profiles with avdmanager list device -c"
  fi
  # Emulators listen on an even console port from 5554 and the next odd one.
  # A lock directory per port keeps two builds on one Mac from picking the
  # same port before either emulator listens.
  port=5554
  lock=
  while [ "$port" -le 5682 ]; do
    candidate="${TMPDIR:-/tmp}/oore-emulator-$port.lock"
    if ! nc -z 127.0.0.1 "$port" >/dev/null 2>&1 && ! nc -z 127.0.0.1 $((port + 1)) >/dev/null 2>&1 &&
      mkdir "$candidate" 2>/dev/null; then
      lock=$candidate
      break
    fi
    port=$((port + 2))
  done
  [ -n "$lock" ] || { rm -rf "$avd_home"; fail "no free emulator port between 5554 and 5682"; }
  serial="emulator-$port"
  emulator_log="$avd_home/emulator.log"
  "$emulator" -avd "$avd" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu swiftshader_indirect >"$emulator_log" 2>&1 &
  pid=$!
  printf 'platform=android\nserial=%s\npid=%s\navd=%s\navd_home=%s\nlock=%s\n' \
    "$serial" "$pid" "$avd" "$avd_home" "$lock" >"$state"
  device_name="$profile (API $api)"
  log "booting $device_name as $serial"
  "$adb" start-server >/dev/null 2>&1
  waited=0
  while :; do
    kill -0 "$pid" 2>/dev/null || { tail -n 20 "$emulator_log" >&2; fail "the emulator exited before it booted"; }
    if [ "$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] &&
      [ "$("$adb" -s "$serial" shell getprop init.svc.bootanim 2>/dev/null | tr -d '\r')" != running ] &&
      "$adb" -s "$serial" shell pm path android >/dev/null 2>&1; then
      break
    fi
    [ "$waited" -ge 600 ] && { tail -n 20 "$emulator_log" >&2; fail "the emulator did not boot within 10 minutes"; }
    sleep 3
    waited=$((waited + 3))
  done
  [ "$("$adb" -s "$serial" emu avd name 2>/dev/null | head -n 1 | tr -d '\r')" = "$avd" ] ||
    fail "$serial is not the emulator this step started"
  for setting in window_animation_scale transition_animation_scale animator_duration_scale; do
    "$adb" -s "$serial" shell settings put global "$setting" 0 >/dev/null 2>&1
  done
  "$adb" -s "$serial" shell input keyevent 82 >/dev/null 2>&1
  OORE_DEVICE_ID=$serial
}

mode=$1
case "$mode" in
  cleanup)
    state=$2
    cleanup
    exit 0
    ;;
  run) ;;
  *) fail "unknown mode $mode" ;;
esac

platform=$2 model=$3 os=$4 state=$5 capture_file=$6 stem=$7 command=$8
mkdir -p "$(dirname "$state")"
# A device an earlier, killed run of this step left behind.
cleanup >/dev/null 2>&1
trap 'cleanup' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
started=$(date +%s)
case "$platform" in
  ios) ios_up ;;
  android) android_up ;;
  *) fail "unknown device platform $platform" ;;
esac
log "$device_name is ready after $(($(date +%s) - started))s ($OORE_DEVICE_ID)"
# For the step's test report.
printf '%s\n' "$device_name" >"$(dirname "$state")/$stem.device"
OORE_DEVICE_PLATFORM=$platform
OORE_DEVICE_NAME=$device_name
export OORE_DEVICE_ID OORE_DEVICE_PLATFORM OORE_DEVICE_NAME
/bin/sh -c "$command"
status=$?
[ "$status" -eq 0 ] || capture
exit "$status"
