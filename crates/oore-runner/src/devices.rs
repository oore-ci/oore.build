//! Simulators and emulators for device steps.
//!
//! A step with `device` runs inside a POSIX shell wrapper that boots a clean
//! iOS simulator or Android emulator, runs the step's command against it,
//! saves a screenshot when the command fails, and removes the device on the
//! way out. The wrapper runs where the step runs, so host and VM builds share
//! it. It records the device in a state file; when a canceled step leaves that
//! file behind, the runner calls the wrapper again to remove the device.

use std::path::{Path, PathBuf};

use oore_contract::pipeline_config::{DevicePlatform, DeviceSpec};

/// Device state and failure screenshots, relative to the build workspace.
pub(crate) const DEVICES_SUBDIR: &str = ".oore/devices";
pub(crate) const CAPTURES_SUBDIR: &str = ".oore/device-captures";

const WRAPPER: &str = include_str!("device_wrapper.sh");

/// Commands that take a device with `-d`.
const DEVICE_COMMANDS: [&[&str]; 6] = [
    &["flutter", "test"],
    &["fvm", "flutter", "test"],
    &["flutter", "drive"],
    &["fvm", "flutter", "drive"],
    &["patrol", "test"],
    &["flutter", "run"],
];

/// Point a plain `flutter test`, `flutter drive` or `patrol test` at the
/// step's device. Compound commands and commands that pick a device
/// themselves are left alone; they can use `$OORE_DEVICE_ID`.
pub(crate) fn with_device_flag(command: &str) -> String {
    let is_compound = ["&&", "||", ";", "|", ">", "<", "`", "$(", "\n", "&"]
        .iter()
        .any(|token| command.contains(token));
    let args: Vec<&str> = command.split_whitespace().collect();
    let takes_device = DEVICE_COMMANDS
        .iter()
        .any(|prefix| args.starts_with(prefix));
    let picks_device = args.iter().any(|arg| {
        let flag = arg.split('=').next().unwrap_or(arg);
        matches!(flag, "-d" | "--device-id" | "--device")
            || (arg.starts_with("-d") && !arg.starts_with("--"))
    });
    if is_compound || !takes_device || picks_device {
        return command.to_string();
    }
    format!("{} -d \"$OORE_DEVICE_ID\"", command.trim_end())
}

/// File names for one step's device files.
pub(crate) fn state_file(workspace: &Path, step_stem: &str) -> PathBuf {
    workspace
        .join(DEVICES_SUBDIR)
        .join(format!("{step_stem}.state"))
}

/// The name of the device a step ran on, such as `iPhone 16 (iOS 18.2)`, as
/// the wrapper recorded it in the host workspace. Falls back to the
/// configured device when the wrapper never got that far.
pub(crate) fn take_device_name(workspace: &Path, step_stem: &str, device: &DeviceSpec) -> String {
    let path = workspace
        .join(DEVICES_SUBDIR)
        .join(format!("{step_stem}.device"));
    let recorded = std::fs::read_to_string(&path).ok();
    let _ = std::fs::remove_file(&path);
    recorded
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| device.label())
}

/// The step's command, run on a fresh device. `workspace` is where the step
/// runs: the host workspace, or the guest workspace in a VM.
pub(crate) fn wrap(
    command: &str,
    device: &DeviceSpec,
    workspace: &Path,
    step_stem: &str,
) -> String {
    let args = [
        "run".to_string(),
        device.platform.as_str().to_string(),
        device.model.as_deref().unwrap_or("").trim().to_string(),
        device.os.as_deref().unwrap_or("").trim().to_string(),
        state_file(workspace, step_stem).display().to_string(),
        workspace
            .join(CAPTURES_SUBDIR)
            .join(format!("{step_stem}.png"))
            .display()
            .to_string(),
        step_stem.to_string(),
        command.to_string(),
    ];
    script_call(&args)
}

/// Removes the device a step left behind, if any. Run on the host.
pub(crate) fn cleanup_command(state: &Path) -> String {
    script_call(&["cleanup".to_string(), state.display().to_string()])
}

fn script_call(args: &[String]) -> String {
    let mut call = format!("/bin/sh -c {} oore-device", shell_quote(WRAPPER));
    for arg in args {
        call.push(' ');
        call.push_str(&shell_quote(arg));
    }
    call
}

/// Short description for the log, such as `an iOS simulator (iPhone 16)`.
pub(crate) fn describe(device: &DeviceSpec) -> String {
    let kind = match device.platform {
        DevicePlatform::Ios => "an iOS simulator",
        DevicePlatform::Android => "an Android emulator",
    };
    let details: Vec<String> = [
        device.model.clone(),
        device.os.as_ref().map(|os| match device.platform {
            DevicePlatform::Ios => format!("iOS {os}"),
            DevicePlatform::Android => format!("API {os}"),
        }),
    ]
    .into_iter()
    .flatten()
    .collect();
    if details.is_empty() {
        kind.to_string()
    } else {
        format!("{kind} ({})", details.join(", "))
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oore-devices-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ios() -> DeviceSpec {
        DeviceSpec {
            platform: DevicePlatform::Ios,
            model: Some("iPhone 16".to_string()),
            os: None,
        }
    }

    #[test]
    fn device_flag_goes_on_plain_test_commands() {
        assert_eq!(
            with_device_flag("flutter test integration_test"),
            "flutter test integration_test -d \"$OORE_DEVICE_ID\""
        );
        assert_eq!(
            with_device_flag("patrol test -t integration_test/app_test.dart"),
            "patrol test -t integration_test/app_test.dart -d \"$OORE_DEVICE_ID\""
        );
        for unchanged in [
            "flutter test -d emulator-5554",
            "flutter test --device-id=x",
            "flutter test && echo done",
            "maestro test flows/",
            "flutter test -dfoo",
            "patrol test --device=x",
        ] {
            assert_eq!(with_device_flag(unchanged), unchanged);
        }
        // Other --device-* flags do not pick the device.
        assert_eq!(
            with_device_flag("flutter drive --device-timeout 60"),
            "flutter drive --device-timeout 60 -d \"$OORE_DEVICE_ID\""
        );
    }

    #[test]
    fn wrap_quotes_every_argument() {
        let wrapped = wrap("flutter test it's", &ios(), Path::new("/ws"), "ui-tests");
        assert!(wrapped.starts_with("/bin/sh -c '"), "{wrapped}");
        assert!(wrapped.ends_with(
            " oore-device 'run' 'ios' 'iPhone 16' '' '/ws/.oore/devices/ui-tests.state' '/ws/.oore/device-captures/ui-tests.png' 'ui-tests' 'flutter test it'\\''s'"
        ), "{wrapped}");
        assert_eq!(describe(&ios()), "an iOS simulator (iPhone 16)");
    }

    /// The wrapper is plain POSIX sh: check its syntax and the cleanup path,
    /// which needs no simulator tools when the state file is gone.
    #[test]
    fn wrapper_is_valid_shell() {
        let status = std::process::Command::new("/bin/sh")
            .args(["-n", "-c", WRAPPER])
            .status()
            .unwrap();
        assert!(status.success());
        let dir = scratch("cleanup");
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(cleanup_command(&dir.join("missing.state")))
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }

    /// Runs the wrapper against fake `xcrun` and checks the whole lifecycle:
    /// create, boot, run with the device env, screenshot on failure, delete.
    #[test]
    fn wrapper_runs_ios_lifecycle_with_fake_tools() {
        let dir = scratch("ios");
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let log = dir.join("xcrun.log");
        let fake = format!(
            r#"#!/bin/sh
echo "$*" >> '{log}'
case "$*" in
  "simctl list runtimes") printf 'iOS 17.5 (17.5 - 21F79) - com.apple.CoreSimulator.SimRuntime.iOS-17-5\niOS 18.2 (18.2 - 22C150) - com.apple.CoreSimulator.SimRuntime.iOS-18-2\n' ;;
  "simctl list devicetypes") printf 'iPhone 15 (com.apple.CoreSimulator.SimDeviceType.iPhone-15)\niPhone 16 Pro (com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro)\niPhone 16 (com.apple.CoreSimulator.SimDeviceType.iPhone-16)\niPad Air (com.apple.CoreSimulator.SimDeviceType.iPad-Air)\n' ;;
  "simctl create"*) echo FAKE-UDID ;;
  "simctl io FAKE-UDID screenshot"*) echo png > "$5" ;;
esac
"#,
            log = log.display()
        );
        let xcrun = bin.join("xcrun");
        std::fs::write(&xcrun, fake).unwrap();
        let mut perms = std::fs::metadata(&xcrun).unwrap().permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
        std::fs::set_permissions(&xcrun, perms).unwrap();

        let ws = dir.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let device = DeviceSpec {
            platform: DevicePlatform::Ios,
            model: None,
            os: None,
        };
        let command = wrap(
            "echo \"id=$OORE_DEVICE_ID name=$OORE_DEVICE_NAME platform=$OORE_DEVICE_PLATFORM\"; exit 3",
            &device,
            &ws,
            "ui",
        );
        let path = format!("{}:{}", bin.display(), std::env::var("PATH").unwrap());
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(&command)
            .current_dir(&ws)
            .env("PATH", path)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert_eq!(output.status.code(), Some(3), "{stdout}\n{output:?}");
        assert!(
            stdout.contains("id=FAKE-UDID name=iPhone 16 (iOS 18.2) platform=ios"),
            "{stdout}"
        );
        let calls = std::fs::read_to_string(&log).unwrap();
        assert!(
            calls.contains(
                "simctl create Oore ui iPhone 16 com.apple.CoreSimulator.SimRuntime.iOS-18-2"
            ),
            "{calls}"
        );
        assert!(calls.contains("simctl bootstatus FAKE-UDID -b"), "{calls}");
        assert!(calls.contains("simctl delete FAKE-UDID"), "{calls}");
        assert!(ws.join(CAPTURES_SUBDIR).join("ui.png").exists());
        assert!(!state_file(&ws, "ui").exists());
        assert_eq!(take_device_name(&ws, "ui", &device), "iPhone 16 (iOS 18.2)");
        assert_eq!(take_device_name(&ws, "ui", &device), "iOS");
    }

    fn executable(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
        let mut perms = std::fs::metadata(path).unwrap().permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
        std::fs::set_permissions(path, perms).unwrap();
    }

    /// The Android lifecycle against a fake SDK: AVD in the workspace, a
    /// port lock, boot checks, and everything removed after.
    #[test]
    fn wrapper_runs_android_lifecycle_with_fake_tools() {
        let dir = scratch("android");
        let sdk = dir.join("sdk");
        let log = dir.join("calls.log");
        let avd_file = dir.join("avd-name");
        std::fs::create_dir_all(sdk.join("system-images/android-34/google_apis/arm64-v8a"))
            .unwrap();
        std::fs::create_dir_all(sdk.join("system-images/android-34/google_apis/x86_64")).unwrap();
        std::fs::write(
            sdk.join("system-images/android-34/google_apis/arm64-v8a/system.img"),
            "",
        )
        .unwrap();
        std::fs::write(
            sdk.join("system-images/android-34/google_apis/x86_64/system.img"),
            "",
        )
        .unwrap();
        executable(
            &sdk.join("emulator/emulator"),
            &format!(
                "#!/bin/sh\necho \"emulator $*\" >> '{log}'\necho \"$2\" > '{avd}'\nexec sleep 30\n",
                log = log.display(),
                avd = avd_file.display()
            ),
        );
        executable(
            &sdk.join("platform-tools/adb"),
            &format!(
                r#"#!/bin/sh
echo "adb $*" >> '{log}'
case "$*" in
  *"getprop sys.boot_completed") [ -s '{avd}' ] && echo 1 ;;
  *"getprop init.svc.bootanim") echo stopped ;;
  *"emu avd name") cat '{avd}'; echo OK ;;
  *"emu kill") pkill -f "sleep 30" ;;
esac
"#,
                log = log.display(),
                avd = avd_file.display()
            ),
        );
        executable(
            &sdk.join("cmdline-tools/latest/bin/avdmanager"),
            &format!("#!/bin/sh\necho \"avdmanager $*\" >> '{}'\n", log.display()),
        );
        let ws = dir.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let tmp = dir.join("tmp");
        std::fs::create_dir_all(&tmp).unwrap();
        let device = DeviceSpec {
            platform: DevicePlatform::Android,
            model: None,
            os: None,
        };
        let command = wrap(
            "echo \"on $OORE_DEVICE_ID as $OORE_DEVICE_NAME\"",
            &device,
            &ws,
            "ui",
        );
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(&command)
            .current_dir(&ws)
            .env("ANDROID_HOME", &sdk)
            .env("TMPDIR", &tmp)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{stdout}\n{output:?}");
        assert!(
            stdout.contains("on emulator-5554 as pixel_7 (API 34)"),
            "{stdout}"
        );
        let calls = std::fs::read_to_string(&log).unwrap();
        assert!(
            calls.contains("avdmanager create avd -n oore_ui_"),
            "{calls}"
        );
        assert!(calls.contains("-d pixel_7"), "{calls}");
        assert!(calls.contains("-port 5554 -no-window"), "{calls}");
        assert!(
            calls.contains("settings put global window_animation_scale 0"),
            "{calls}"
        );
        assert!(calls.contains("emu kill"), "{calls}");
        assert!(!state_file(&ws, "ui").exists());
        assert!(!ws.join(DEVICES_SUBDIR).join("avd-ui").exists());
        assert!(!tmp.join("oore-emulator-5554.lock").exists());
    }
}
