//! Shared OS, process, privilege, launchd plist, filesystem, URL, and terminal
//! operation helpers used across `oore` modules.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Output, Stdio};
use std::time::{Duration, Instant};

use anyhow::Context;
use oore_cli_ui::Terminal;
use serde_json::Value;

pub(crate) const COMMAND_TIMEOUT: Duration = Duration::from_secs(15);

pub(crate) fn current_effective_uid() -> u32 {
    // SAFETY: `geteuid` has no preconditions and returns the effective user id.
    unsafe { libc::geteuid() }
}

pub(crate) fn symlink_metadata_opt(path: &Path) -> anyhow::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("failed to inspect {}", path.display())),
    }
}

pub(crate) fn path_exists(path: &Path) -> anyhow::Result<bool> {
    Ok(symlink_metadata_opt(path)?.is_some())
}

pub(crate) fn remove_file_if_present(path: &Path, label: &str) -> anyhow::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => {
            Err(error).with_context(|| format!("failed to remove {label} {}", path.display()))
        }
    }
}

pub(crate) fn read_trimmed_file(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(crate) fn set_private_permissions(path: &Path) -> anyhow::Result<()> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).with_context(|| {
        format!(
            "failed to set restrictive permissions on {}",
            path.display()
        )
    })
}

pub(crate) fn create_private_file(path: &Path) -> anyhow::Result<fs::File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .with_context(|| format!("failed to create private file {}", path.display()))
}

pub(crate) fn write_private_contents(path: &Path, contents: &[u8]) -> anyhow::Result<()> {
    let mut file = create_private_file(path)?;
    file.write_all(contents)
        .with_context(|| format!("failed to write private file {}", path.display()))?;
    file.sync_all()
        .with_context(|| format!("failed to sync private file {}", path.display()))
}

pub(crate) fn write_atomic_file(
    path: &Path,
    contents: &[u8],
    mode: u32,
    prefix: &str,
    label: &str,
) -> anyhow::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .with_context(|| format!("failed to create directory {}", parent.display()))?;
    let mut staged = tempfile::Builder::new()
        .prefix(prefix)
        .tempfile_in(parent)
        .with_context(|| format!("failed to stage {label} in {}", parent.display()))?;
    staged
        .as_file()
        .set_permissions(fs::Permissions::from_mode(mode))?;
    staged.as_file_mut().write_all(contents)?;
    staged.as_file_mut().sync_all()?;
    staged
        .persist(path)
        .map_err(|error| error.error)
        .with_context(|| format!("failed to publish {label} {}", path.display()))?;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    Ok(())
}

pub(crate) fn secure_private_directory(path: &Path) -> anyhow::Result<()> {
    let metadata = fs::symlink_metadata(path)
        .with_context(|| format!("failed to inspect private directory {}", path.display()))?;
    anyhow::ensure!(
        metadata.file_type().is_dir()
            && !metadata.file_type().is_symlink()
            && metadata.uid() == current_effective_uid(),
        "private directory has unsafe ownership or type: {}",
        path.display()
    );
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .with_context(|| format!("failed to secure private directory {}", path.display()))
}

pub(crate) fn sync_file_contents(path: &Path) -> anyhow::Result<()> {
    OpenOptions::new()
        .read(true)
        .open(path)
        .with_context(|| format!("failed to open {} for sync", path.display()))?
        .sync_all()
        .with_context(|| format!("failed to sync {}", path.display()))
}

pub(crate) fn sync_directory(path: &Path) -> anyhow::Result<()> {
    fs::File::open(path)
        .with_context(|| format!("failed to open directory {} for sync", path.display()))?
        .sync_all()
        .with_context(|| format!("failed to sync directory {}", path.display()))
}

pub(crate) fn sync_parent_directories(paths: &[&Path]) -> anyhow::Result<()> {
    let parents: BTreeSet<PathBuf> = paths
        .iter()
        .filter_map(|path| path.parent().map(Path::to_path_buf))
        .collect();
    for parent in parents {
        sync_directory(&parent)?;
    }
    Ok(())
}

pub(crate) fn wait_until(
    timeout: Duration,
    interval: Duration,
    mut predicate: impl FnMut() -> anyhow::Result<bool>,
) -> anyhow::Result<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if predicate()? {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            return Ok(false);
        }
        std::thread::sleep(interval);
    }
}

pub(crate) fn command_output_timeout(
    mut command: Command,
    action: &str,
    timeout: Duration,
) -> anyhow::Result<Output> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .with_context(|| format!("failed while {action}"))?;
    let deadline = Instant::now() + timeout;
    loop {
        if child
            .try_wait()
            .with_context(|| format!("failed while {action}"))?
            .is_some()
        {
            return child
                .wait_with_output()
                .with_context(|| format!("failed while {action}"));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("timed out while {action}");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub(crate) fn command_status_timeout(
    command: &mut Command,
    description: &str,
    timeout: Duration,
) -> anyhow::Result<ExitStatus> {
    let mut child = command
        .spawn()
        .with_context(|| format!("failed to start {description}"))?;
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child
            .try_wait()
            .with_context(|| format!("failed to wait for {description}"))?
        {
            return Ok(status);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!(
                "{description} timed out after {} seconds",
                timeout.as_secs()
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(crate) fn command_detail(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        return stderr.trim().to_string();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !stdout.trim().is_empty() {
        return stdout.trim().to_string();
    }
    output.status.to_string()
}

pub(crate) fn ensure_command_success(output: &Output, action: &str) -> anyhow::Result<()> {
    if output.status.success() {
        return Ok(());
    }
    anyhow::bail!("{action} failed: {}", command_detail(output))
}

pub(crate) fn sudo_output(tool: &str, args: &[&OsStr]) -> anyhow::Result<Output> {
    let mut command = Command::new("/usr/bin/sudo");
    command.arg("-n").arg(tool).args(args);
    command_output_timeout(
        command,
        &format!("running privileged {tool}"),
        COMMAND_TIMEOUT,
    )
}

pub(crate) fn sudo_checked(tool: &str, args: &[&OsStr], action: &str) -> anyhow::Result<()> {
    let output = sudo_output(tool, args)?;
    ensure_command_success(&output, action)
}

pub(crate) fn sudo_install_file(
    source: &Path,
    target: &Path,
    mode: &str,
    action: &str,
) -> anyhow::Result<()> {
    sudo_checked(
        "/usr/bin/install",
        &[
            OsStr::new("-o"),
            OsStr::new("root"),
            OsStr::new("-g"),
            OsStr::new("wheel"),
            OsStr::new("-m"),
            OsStr::new(mode),
            source.as_os_str(),
            target.as_os_str(),
        ],
        action,
    )
}

pub(crate) fn sudo_rm_f(target: &Path, action: &str) -> anyhow::Result<()> {
    sudo_checked("/bin/rm", &[OsStr::new("-f"), target.as_os_str()], action)
}

pub(crate) fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub(crate) fn plist_arguments(document: &Value, context: &str) -> anyhow::Result<Vec<String>> {
    document
        .get("ProgramArguments")
        .and_then(Value::as_array)
        .with_context(|| format!("{context} has no ProgramArguments"))?
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .with_context(|| format!("{context} ProgramArguments must be strings"))
        })
        .collect()
}

pub(crate) fn option_value<'a>(arguments: &'a [String], option: &str) -> Option<&'a str> {
    let prefix = format!("{option}=");
    for (index, arg) in arguments.iter().enumerate() {
        if arg == option {
            return arguments
                .get(index + 1)
                .map(String::as_str)
                .filter(|value| !value.trim().is_empty());
        }
        if let Some(value) = arg.strip_prefix(&prefix)
            && !value.trim().is_empty()
        {
            return Some(value);
        }
    }
    None
}

pub(crate) fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

pub(crate) fn url_from_socket_address(address: SocketAddr) -> String {
    let ip = match address.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    format!("http://{}", SocketAddr::new(ip, address.port()))
}

pub(crate) fn run_operation<T>(
    terminal: &Terminal,
    start: &str,
    done: &str,
    failed: &str,
    work: impl FnOnce() -> anyhow::Result<T>,
) -> anyhow::Result<T> {
    let operation = terminal.operation(start);
    match work() {
        Ok(value) => {
            operation.done(done);
            Ok(value)
        }
        Err(error) => {
            operation.failed(failed);
            Err(error)
        }
    }
}

pub(crate) async fn run_operation_async<T, F>(
    terminal: &Terminal,
    start: &str,
    done: &str,
    failed: &str,
    work: F,
) -> anyhow::Result<T>
where
    F: std::future::Future<Output = anyhow::Result<T>>,
{
    let operation = terminal.operation(start);
    match work.await {
        Ok(value) => {
            operation.done(done);
            Ok(value)
        }
        Err(error) => {
            operation.failed(failed);
            Err(error)
        }
    }
}
