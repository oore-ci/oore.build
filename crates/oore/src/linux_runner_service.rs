//! The runner as a systemd service on Linux.
//!
//! macOS runners are launchd services that `oore setup` manages. On Linux
//! the CLI is installed on its own, so `oore runner install-service` writes
//! one systemd unit that runs `oore runner start` as the account that
//! registered the runner, with that account's build tools on its PATH.

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::Context;

pub const UNIT_NAME: &str = "oore-runner.service";
const UNIT_DIR: &str = "/etc/systemd/system";

/// Environment the service keeps from the shell that installed it, so builds
/// find the same Flutter, Android SDK and JDK as `oore doctor` did there.
const KEPT_ENV: &[&str] = &[
    "PATH",
    "ANDROID_HOME",
    "ANDROID_SDK_ROOT",
    "JAVA_HOME",
    "GRADLE_USER_HOME",
    "PUB_CACHE",
    "FLUTTER_ROOT",
    "XDG_CACHE_HOME",
    "OORE_INSTALL_ROOT",
];

pub fn unit_path() -> PathBuf {
    Path::new(UNIT_DIR).join(UNIT_NAME)
}

pub struct UnitSpec<'a> {
    pub user: &'a str,
    pub home: &'a Path,
    pub executable: &'a Path,
    pub config: &'a Path,
    pub env: Vec<(String, String)>,
}

/// systemd unit text. Values are quoted for systemd, so paths with spaces
/// and `%` work.
pub fn render_unit(spec: &UnitSpec<'_>) -> String {
    let mut unit = String::new();
    unit.push_str("# Written by `oore runner install-service`. Run it again to update.\n");
    unit.push_str("[Unit]\n");
    unit.push_str("Description=Oore build runner\n");
    unit.push_str("Wants=network-online.target\n");
    unit.push_str("After=network-online.target\n\n");
    unit.push_str("[Service]\n");
    unit.push_str("Type=simple\n");
    unit.push_str(&format!("User={}\n", spec.user));
    // `~` is the home of `User=`. systemd does not unquote this key.
    unit.push_str("WorkingDirectory=~\n");
    unit.push_str(&format!(
        "Environment={}\n",
        quote_env(&format!("HOME={}", spec.home.display()))
    ));
    for (key, value) in &spec.env {
        unit.push_str(&format!(
            "Environment={}\n",
            quote_env(&format!("{key}={value}"))
        ));
    }
    unit.push_str(&format!(
        "ExecStart={} runner start --config {}\n",
        quote_exec(&spec.executable.display().to_string()),
        quote_exec(&spec.config.display().to_string())
    ));
    unit.push_str("Restart=always\n");
    unit.push_str("RestartSec=10\n");
    // The runner stops its build steps itself on SIGTERM; give it time.
    unit.push_str("KillMode=mixed\n");
    unit.push_str("TimeoutStopSec=90\n\n");
    unit.push_str("[Install]\n");
    unit.push_str("WantedBy=multi-user.target\n");
    unit
}

/// An `Environment=` assignment: quoted, with `%` specifiers escaped.
/// systemd does not expand `$` there.
fn quote_env(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%");
    format!("\"{escaped}\"")
}

/// An `ExecStart=` word, where systemd also expands `$VARIABLE`.
fn quote_exec(value: &str) -> String {
    quote_env(&value.replace('$', "$$"))
}

pub fn kept_env() -> Vec<(String, String)> {
    KEPT_ENV
        .iter()
        .filter_map(|key| {
            let value = std::env::var(key).ok()?;
            (!value.is_empty() && !value.contains('\n')).then(|| (key.to_string(), value))
        })
        .collect()
}

fn is_root() -> bool {
    // SAFETY: `geteuid` takes no arguments and cannot fail.
    unsafe { libc::geteuid() == 0 }
}

/// Runs a command as root: directly when this process is root, else through
/// `sudo`, which asks for a password on the terminal when it needs one.
fn run_as_root(program: &str, args: &[&str]) -> anyhow::Result<()> {
    let mut command = if is_root() {
        Command::new(program)
    } else {
        let mut sudo = Command::new("sudo");
        sudo.arg(program);
        sudo
    };
    let status = command
        .args(args)
        .status()
        .with_context(|| format!("failed to run {program}"))?;
    anyhow::ensure!(
        status.success(),
        "`{}{program} {}` failed ({status})",
        if is_root() { "" } else { "sudo " },
        args.join(" ")
    );
    Ok(())
}

fn require_systemd() -> anyhow::Result<()> {
    anyhow::ensure!(
        Path::new("/run/systemd/system").is_dir(),
        "this machine does not run systemd. Keep `oore runner start` running with your own process supervisor instead"
    );
    Ok(())
}

pub fn install(user: &str, home: &Path, executable: &Path, config: &Path) -> anyhow::Result<()> {
    require_systemd()?;
    anyhow::ensure!(
        config.is_file(),
        "this machine has no registered runner at {}. Run `oore runner register` first",
        config.display()
    );
    let unit = render_unit(&UnitSpec {
        user,
        home,
        executable,
        config,
        env: kept_env(),
    });
    let staged = tempfile::Builder::new()
        .prefix("oore-runner-unit-")
        .tempfile()
        .context("failed to stage the systemd unit")?;
    std::fs::write(staged.path(), unit).context("failed to write the systemd unit")?;
    let destination = unit_path();
    let staged_path = staged.path().display().to_string();
    let destination_path = destination.display().to_string();
    println!("Installing {destination_path} (needs root)...");
    run_as_root(
        "install",
        &[
            "-m",
            "0644",
            "-o",
            "root",
            "-g",
            "root",
            &staged_path,
            &destination_path,
        ],
    )?;
    run_as_root("systemctl", &["daemon-reload"])?;
    run_as_root("systemctl", &["enable", UNIT_NAME])?;
    // Restart rather than start, so a second install picks up the new unit.
    run_as_root("systemctl", &["restart", UNIT_NAME])?;
    println!("The runner runs as {user} and starts at boot.");
    println!("Status: systemctl status {UNIT_NAME}");
    println!("Logs:   journalctl -u {UNIT_NAME} -f");
    Ok(())
}

pub fn uninstall() -> anyhow::Result<()> {
    let destination = unit_path();
    if !destination.exists() {
        println!(
            "No runner service is installed ({} is missing).",
            destination.display()
        );
        return Ok(());
    }
    require_systemd()?;
    run_as_root("systemctl", &["disable", "--now", UNIT_NAME])?;
    run_as_root("rm", &["-f", &destination.display().to_string()])?;
    run_as_root("systemctl", &["daemon-reload"])?;
    println!("Removed the runner service. The runner's registration and caches are kept.");
    Ok(())
}

/// How to restart the runner so it reads new settings.
pub fn restart_hint() -> String {
    format!("sudo systemctl restart {UNIT_NAME}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unit_runs_the_runner_as_the_user_with_their_tools() {
        let unit = render_unit(&UnitSpec {
            user: "builder",
            home: Path::new("/home/builder"),
            executable: Path::new("/home/builder/.oore/bin/oore"),
            config: Path::new("/home/builder/.oore/runner.json"),
            env: vec![
                ("PATH".into(), "/opt/flutter/bin:/usr/bin".into()),
                ("ANDROID_HOME".into(), "/opt/android sdk".into()),
            ],
        });
        assert!(unit.contains("User=builder\n"));
        assert!(unit.contains("WorkingDirectory=~\n"));
        assert!(unit.contains("Environment=\"HOME=/home/builder\"\n"));
        assert!(unit.contains("Environment=\"PATH=/opt/flutter/bin:/usr/bin\"\n"));
        assert!(unit.contains("Environment=\"ANDROID_HOME=/opt/android sdk\"\n"));
        assert!(unit.contains(
            "ExecStart=\"/home/builder/.oore/bin/oore\" runner start --config \"/home/builder/.oore/runner.json\"\n"
        ));
        assert!(unit.contains("Restart=always\n"));
        assert!(unit.contains("WantedBy=multi-user.target\n"));
    }

    #[test]
    fn unit_values_escape_systemd_specifiers() {
        assert_eq!(quote_env("A=a%b$c\"d"), "\"A=a%%b$c\\\"d\"");
        assert_eq!(quote_exec("/opt/$x"), "\"/opt/$$x\"");
    }
}
