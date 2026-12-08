#!/bin/sh
# Oore device step wrapper. POSIX sh; runs on the runner host or in a VM.
#   run <platform> <model> <os> <state-file> <capture-file> <stem> <command>
#   cleanup <state-file>
# The state file records the device so a canceled step can still remove it.

log() { printf '[oore-device] %s\n' "$*"; }
fail() { printf '[oore-device] %s\n' "$*" >&2; exit 1; }
state_value() { sed -n "s/^$1=//p" "$state" 2>/dev/null | head -n 1; }

android_sdk() {
  sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
  adb="$sdk/platform-tools/adb"
  [ -x "$adb" ] || adb=$(command -v adb 2>/dev/null || echo adb)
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
      avd_home=$(state_value avd_home)
      [ -n "$serial" ] && "$adb" -s "$serial" emu kill >/dev/null 2>&1
      if [ -n "$pid" ]; then
        tries=0
        while kill -0 "$pid" 2>/dev/null && [ "$tries" -lt 10 ]; do
          sleep 1
          tries=$((tries + 1))
        done
        kill -9 "$pid" 2>/dev/null
      fi
      [ -n "$avd_home" ] && rm -rf "$avd_home"
      ;;
  esac
  rm -f "$state"
  log "removed $(state_label)"
}

state_label() { if [ -n "${device_name:-}" ]; then echo "$device_name"; else echo "the device"; fi; }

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
  runtime=$(xcrun simctl list runtimes | awk -v want="$os" '
    $1 == "iOS" && $0 !~ /unavailable/ {
      if (want == "" || $2 == want || index($2, want ".") == 1) { id = $NF; version = $2 }
    }
    END { if (id != "") print id " " version }')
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
  created=$(printf '%s\n' "$candidates" | while IFS= read -r type; do
    [ -n "$type" ] || continue
    if udid=$(xcrun simctl create "Oore $stem" "$type" "$runtime" 2>/dev/null) && [ -n "$udid" ]; then
      printf '%s\t%s\n' "$udid" "$type"
      break
    fi
  done)
  [ -n "$created" ] || fail "could not create ${model:-an iPhone} simulator on iOS $runtime_version: list device types with xcrun simctl list devicetypes"
  udid=$(printf '%s' "$created" | cut -f 1)
  device_name="$(printf '%s' "$created" | cut -f 2) (iOS $runtime_version)"
  printf 'platform=ios\nid=%s\n' "$udid" >"$state"
  log "booting $device_name"
  xcrun simctl bootstatus "$udid" -b >/dev/null || fail "the simulator did not boot"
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
    api=$(ls "$sdk/system-images" 2>/dev/null | sed -n 's/^android-\([0-9][0-9]*\)$/\1/p' | sort -n | tail -n 1)
  fi
  image=
  if [ -n "$api" ]; then
    for tag in google_apis google_apis_playstore default; do
      if [ -d "$sdk/system-images/android-$api/$tag/$abi" ]; then
        image="system-images;android-$api;$tag;$abi"
        break
      fi
    done
  fi
  if [ -z "$image" ]; then
    api=${api:-35}
    image="system-images;android-$api;google_apis;$abi"
    [ -n "$sdkmanager" ] || fail "no Android $api system image is installed and sdkmanager was not found"
    log "installing $image"
    yes | "$sdkmanager" --licenses >/dev/null 2>&1
    "$sdkmanager" "$image" >/dev/null || fail "could not install $image"
  fi
  avd="oore_$(printf '%s' "$stem" | tr -c 'A-Za-z0-9_' '_')"
  avd_home="$(dirname "$state")/avd-$stem"
  rm -rf "$avd_home"
  mkdir -p "$avd_home"
  export ANDROID_AVD_HOME="$avd_home"
  profile=${model:-pixel_7}
  if ! echo no | "$avdmanager" create avd -n "$avd" -k "$image" -d "$profile" --force >/dev/null 2>&1; then
    rm -rf "$avd_home"
    fail "could not create an emulator for $profile on $image: list profiles with avdmanager list device -c"
  fi
  # Emulators listen on an even console port from 5554 and the next odd one.
  port=5554
  while [ "$port" -le 5682 ]; do
    if ! nc -z 127.0.0.1 "$port" >/dev/null 2>&1 && ! nc -z 127.0.0.1 $((port + 1)) >/dev/null 2>&1; then
      break
    fi
    port=$((port + 2))
  done
  serial="emulator-$port"
  emulator_log="$avd_home/emulator.log"
  "$emulator" -avd "$avd" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu swiftshader_indirect >"$emulator_log" 2>&1 &
  pid=$!
  printf 'platform=android\nserial=%s\npid=%s\navd_home=%s\n' "$serial" "$pid" "$avd_home" >"$state"
  device_name="$profile (API $api)"
  log "booting $device_name as $serial"
  "$adb" start-server >/dev/null 2>&1
  waited=0
  while :; do
    kill -0 "$pid" 2>/dev/null || { tail -n 20 "$emulator_log" >&2; fail "the emulator exited before it booted"; }
    booted=$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
    [ "$booted" = 1 ] && break
    [ "$waited" -ge 600 ] && { tail -n 20 "$emulator_log" >&2; fail "the emulator did not boot within 10 minutes"; }
    sleep 3
    waited=$((waited + 3))
  done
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
trap 'cleanup' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
started=$(date +%s)
case "$platform" in
  ios) ios_up ;;
  android) android_up ;;
  *) fail "unknown device platform $platform" ;;
esac
log "$device_name is ready after $(($(date +%s) - started))s ($OORE_DEVICE_ID)"
OORE_DEVICE_PLATFORM=$platform
OORE_DEVICE_NAME=$device_name
export OORE_DEVICE_ID OORE_DEVICE_PLATFORM OORE_DEVICE_NAME
/bin/sh -c "$command"
status=$?
[ "$status" -eq 0 ] || capture
exit "$status"
