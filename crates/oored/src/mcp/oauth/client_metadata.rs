//! Client identity for MCP sign-in: OAuth Client ID Metadata Documents
//! (draft-ietf-oauth-client-id-metadata-document-00, as MCP 2026-07-28
//! uses them).
//!
//! A client's `client_id` is an HTTPS URL. The daemon fetches the JSON
//! document at that URL, checks that it names the same `client_id`, and
//! takes the client's name, logo and redirect URIs from it.
//!
//! Fetching a URL a stranger chose is a server-side request forgery risk, so
//! the fetch is narrow:
//!
//! - HTTPS only, on a host name or public IP address.
//! - Every address the name resolves to must be public (no loopback,
//!   private, link-local, CGNAT, multicast or documentation ranges), and the
//!   connection is pinned to those checked addresses, so DNS cannot change
//!   between the check and the request.
//! - No proxy from the environment, no redirects, 5 second timeout, 16 KiB
//!   body.
//!
//! There is no exception for local-only instances: a client on the same
//! computer connects with an API token instead (see the MCP docs page), and a
//! `localhost` metadata URL would let any local program claim any name. Tests
//! may allow their own local server with [`allow_origin_for_tests`].

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use url::Url;

/// Longest `client_id` and other URLs taken from a document.
const MAX_URL_CHARS: usize = 2048;
/// Largest metadata document.
const MAX_DOCUMENT_BYTES: usize = 16 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
/// How long a document is kept when its response does not say.
const DEFAULT_CACHE_SECS: u64 = 5 * 60;
/// The longest a document is kept, whatever its response says.
const MAX_CACHE_SECS: u64 = 60 * 60;
const MAX_CACHE_ENTRIES: usize = 256;
const MAX_REDIRECT_URIS: usize = 20;
const MAX_CLIENT_NAME_CHARS: usize = 100;

/// What the daemon takes from a client's metadata document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientMetadata {
    pub client_id: String,
    pub client_name: String,
    pub client_uri: Option<String>,
    pub logo_uri: Option<String>,
    /// Only the redirect URIs Oore would send a browser to: HTTPS, or HTTP
    /// on a loopback host.
    pub redirect_uris: Vec<String>,
}

/// Why a client could not be identified. Shown to the person on an error
/// page, never sent to the client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientError(pub String);

impl ClientError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

/// Recently fetched documents, by `client_id`.
#[derive(Default)]
pub struct ClientCache {
    entries: Mutex<HashMap<String, (Instant, Arc<ClientMetadata>)>>,
}

impl ClientCache {
    fn get(&self, client_id: &str) -> Option<Arc<ClientMetadata>> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        entries
            .get(client_id)
            .filter(|(until, _)| *until > Instant::now())
            .map(|(_, metadata)| metadata.clone())
    }

    fn put(&self, metadata: Arc<ClientMetadata>, keep: Duration) {
        if keep.is_zero() {
            return;
        }
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if entries.len() >= MAX_CACHE_ENTRIES {
            entries.retain(|_, (until, _)| *until > now);
        }
        if entries.len() >= MAX_CACHE_ENTRIES {
            return;
        }
        entries.insert(metadata.client_id.clone(), (now + keep, metadata));
    }
}

// ── Test-only local servers ──────────────────────────────────────

#[cfg(test)]
static TEST_ORIGINS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Lets tests serve metadata documents from a local HTTP server, such as
/// `http://127.0.0.1:41234`. Compiled into tests only: a running daemon has
/// no way to relax the rules.
#[cfg(test)]
pub fn allow_origin_for_tests(origin: &str) {
    TEST_ORIGINS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(origin.to_string());
}

#[cfg(test)]
fn allowed_for_tests(url: &Url) -> bool {
    let origin = url.origin().ascii_serialization();
    TEST_ORIGINS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(&origin)
}

#[cfg(not(test))]
fn allowed_for_tests(_url: &Url) -> bool {
    false
}

// ── Checks ───────────────────────────────────────────────────────

/// The `client_id` as a URL, if it may be one: HTTPS, a path, no user name,
/// password or fragment, and written exactly as the parser writes it back
/// (no dot segments, upper-case host or default port), so that comparing
/// it with the document's `client_id` is a plain string comparison.
pub fn parse_client_id(raw: &str) -> Result<Url, ClientError> {
    let invalid = || {
        ClientError::new("The app's client ID must be the HTTPS address of its metadata document.")
    };
    if raw.is_empty() || raw.len() > MAX_URL_CHARS {
        return Err(invalid());
    }
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if url.scheme() != "https" && !allowed_for_tests(&url) {
        return Err(invalid());
    }
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path() == "/"
        || url.as_str() != raw
    {
        return Err(invalid());
    }
    Ok(url)
}

/// A redirect URI Oore would send a browser to: HTTPS, or HTTP on
/// `localhost`, `127.0.0.1` or `[::1]` (MCP requires one or the other). No
/// fragment, user name or password.
pub fn redirect_uri_allowed(raw: &str) -> bool {
    if raw.len() > MAX_URL_CHARS {
        return false;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        "https" => url.host().is_some(),
        "http" => is_loopback_url(&url),
        _ => false,
    }
}

/// Whether a URL points at this computer.
pub fn is_loopback_url(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn https_url(value: Option<&Value>) -> Option<String> {
    let raw = value?.as_str()?;
    let url = Url::parse(raw).ok()?;
    (raw.len() <= MAX_URL_CHARS && url.scheme() == "https" && url.host().is_some())
        .then(|| url.to_string())
}

/// Printable text only, trimmed and cut to `max` characters.
fn clean_text(raw: &str, max: usize) -> String {
    raw.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// Checks a fetched document against the URL it came from.
pub fn validate_document(client_id: &str, body: &[u8]) -> Result<ClientMetadata, ClientError> {
    let doc: Value = serde_json::from_slice(body)
        .map_err(|_| ClientError::new("The app's metadata document is not valid JSON."))?;
    let Some(doc) = doc.as_object() else {
        return Err(ClientError::new(
            "The app's metadata document is not a JSON object.",
        ));
    };
    if doc.get("client_id").and_then(Value::as_str) != Some(client_id) {
        return Err(ClientError::new(
            "The app's metadata document names a different client ID than its address.",
        ));
    }
    // Oore only takes public clients: it cannot check a client's key or
    // secret, so a document that says it has one is refused rather than
    // treated as weaker than it claims to be.
    if let Some(method) = doc.get("token_endpoint_auth_method")
        && method.as_str() != Some("none")
    {
        return Err(ClientError::new(
            "The app wants to sign in with a client secret or key. Oore only accepts apps that use PKCE without one.",
        ));
    }
    if doc.contains_key("client_secret") || doc.contains_key("client_secret_expires_at") {
        return Err(ClientError::new(
            "The app's metadata document contains a client secret, which is not allowed.",
        ));
    }
    let client_name = doc
        .get("client_name")
        .and_then(Value::as_str)
        .map(|name| clean_text(name, MAX_CLIENT_NAME_CHARS))
        .filter(|name| !name.is_empty())
        .ok_or_else(|| ClientError::new("The app's metadata document has no client_name."))?;
    let listed = doc
        .get("redirect_uris")
        .and_then(Value::as_array)
        .ok_or_else(|| ClientError::new("The app's metadata document has no redirect_uris."))?;
    let redirect_uris: Vec<String> = listed
        .iter()
        .take(MAX_REDIRECT_URIS)
        .filter_map(Value::as_str)
        .filter(|uri| redirect_uri_allowed(uri))
        .map(str::to_string)
        .collect();
    if redirect_uris.is_empty() {
        return Err(ClientError::new(
            "The app's metadata document lists no redirect URI Oore can use (HTTPS, or HTTP on localhost).",
        ));
    }
    Ok(ClientMetadata {
        client_id: client_id.to_string(),
        client_name,
        client_uri: https_url(doc.get("client_uri")),
        logo_uri: https_url(doc.get("logo_uri")),
        redirect_uris,
    })
}

/// Whether the daemon may connect to an address of a metadata host.
fn address_allowed(ip: IpAddr) -> bool {
    crate::notification_dispatch::is_public_notification_ip(ip)
}

/// How long to keep a document, from its `Cache-Control`.
fn cache_duration(headers: &reqwest::header::HeaderMap) -> Duration {
    let Some(value) = headers
        .get(reqwest::header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
    else {
        return Duration::from_secs(DEFAULT_CACHE_SECS);
    };
    let mut secs = DEFAULT_CACHE_SECS;
    for directive in value.split(',').map(str::trim) {
        let lower = directive.to_ascii_lowercase();
        if lower == "no-store" || lower == "no-cache" {
            return Duration::ZERO;
        }
        if let Some(age) = lower.strip_prefix("max-age=") {
            secs = age.trim_matches('"').parse().unwrap_or(DEFAULT_CACHE_SECS);
        }
    }
    Duration::from_secs(secs.min(MAX_CACHE_SECS))
}

// ── Fetch ────────────────────────────────────────────────────────

/// The client's metadata, from the cache or fetched now.
pub async fn resolve(
    cache: &ClientCache,
    client_id: &str,
) -> Result<Arc<ClientMetadata>, ClientError> {
    let url = parse_client_id(client_id)?;
    if let Some(found) = cache.get(client_id) {
        return Ok(found);
    }
    let (metadata, keep) = fetch(&url).await?;
    let metadata = Arc::new(metadata);
    cache.put(metadata.clone(), keep);
    Ok(metadata)
}

async fn fetch(url: &Url) -> Result<(ClientMetadata, Duration), ClientError> {
    let unreachable = || ClientError::new("Could not fetch the app's metadata document.");
    let not_public = || {
        ClientError::new(
            "The app's metadata document is on a private or local network address, which Oore does not fetch.",
        )
    };
    let port = url.port_or_known_default().ok_or_else(unreachable)?;
    let local_test = allowed_for_tests(url);

    let mut builder = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("oored/", env!("CARGO_PKG_VERSION")));
    if !local_test {
        builder = builder.https_only(true);
        match url.host() {
            Some(url::Host::Domain(domain)) => {
                let addresses: Vec<SocketAddr> = tokio::net::lookup_host((domain, port))
                    .await
                    .map_err(|_| unreachable())?
                    .collect();
                if addresses.is_empty() || !addresses.iter().all(|a| address_allowed(a.ip())) {
                    return Err(not_public());
                }
                builder = builder.resolve_to_addrs(domain, &addresses);
            }
            Some(url::Host::Ipv4(ip)) if !address_allowed(IpAddr::V4(ip)) => {
                return Err(not_public());
            }
            Some(url::Host::Ipv6(ip)) if !address_allowed(IpAddr::V6(ip)) => {
                return Err(not_public());
            }
            _ => {}
        }
    }
    let client = builder.build().map_err(|_| unreachable())?;
    let mut response = client
        .get(url.clone())
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| unreachable())?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(ClientError::new(format!(
            "The app's metadata document answered {} instead of 200.",
            response.status().as_u16()
        )));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_DOCUMENT_BYTES as u64)
    {
        return Err(ClientError::new(
            "The app's metadata document is too large.",
        ));
    }
    let keep = cache_duration(response.headers());
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unreachable())? {
        if body.len() + chunk.len() > MAX_DOCUMENT_BYTES {
            return Err(ClientError::new(
                "The app's metadata document is too large.",
            ));
        }
        body.extend_from_slice(&chunk);
    }
    let metadata = validate_document(url.as_str(), &body)?;
    Ok((metadata, keep))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_ids_must_be_exact_https_urls_with_a_path() {
        assert!(parse_client_id("https://app.example.com/oauth/client.json").is_ok());
        for bad in [
            "",
            "http://app.example.com/client.json",
            "https://app.example.com",
            "https://app.example.com/",
            "https://user@app.example.com/client.json",
            "https://app.example.com/client.json#frag",
            "https://APP.example.com/client.json",
            "https://app.example.com/a/../client.json",
            "https://app.example.com:443/client.json",
            "app.example.com/client.json",
            "javascript:alert(1)",
        ] {
            assert!(parse_client_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn redirect_uris_are_https_or_loopback_http() {
        for good in [
            "https://claude.ai/api/mcp/auth_callback",
            "http://localhost:3000/callback",
            "http://127.0.0.1:8123/cb",
            "http://[::1]:9/cb",
        ] {
            assert!(redirect_uri_allowed(good), "{good}");
        }
        for bad in [
            "http://example.com/cb",
            "javascript:alert(1)",
            "data:text/html,hi",
            "cursor://callback",
            "https://example.com/cb#x",
            "https://u:p@example.com/cb",
            "http://localhost.example.com/cb",
        ] {
            assert!(!redirect_uri_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn documents_are_checked() {
        let id = "https://app.example.com/client.json";
        let ok = serde_json::json!({
            "client_id": id,
            "client_name": "  Example\u{0} Chat ",
            "redirect_uris": ["https://app.example.com/cb", "cursor://x", "http://evil.example/cb"],
            "logo_uri": "http://insecure.example/logo.png",
            "client_uri": "https://app.example.com",
            "token_endpoint_auth_method": "none",
        });
        let metadata = validate_document(id, ok.to_string().as_bytes()).unwrap();
        assert_eq!(metadata.client_name, "Example Chat");
        assert_eq!(metadata.redirect_uris, vec!["https://app.example.com/cb"]);
        assert_eq!(metadata.logo_uri, None);
        assert_eq!(
            metadata.client_uri.as_deref(),
            Some("https://app.example.com/")
        );

        let mut other = ok.clone();
        other["client_id"] = "https://evil.example/client.json".into();
        assert!(validate_document(id, other.to_string().as_bytes()).is_err());
        let mut secret = ok.clone();
        secret["token_endpoint_auth_method"] = "client_secret_basic".into();
        assert!(validate_document(id, secret.to_string().as_bytes()).is_err());
        let mut nameless = ok.clone();
        nameless["client_name"] = " ".into();
        assert!(validate_document(id, nameless.to_string().as_bytes()).is_err());
        let mut no_redirects = ok;
        no_redirects["redirect_uris"] = serde_json::json!(["cursor://x"]);
        assert!(validate_document(id, no_redirects.to_string().as_bytes()).is_err());
        assert!(validate_document(id, b"[1]").is_err());
    }

    #[test]
    fn private_addresses_are_never_fetched() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.1",
            "172.16.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(!address_allowed(ip.parse().unwrap()), "{ip}");
        }
        assert!(address_allowed("93.184.216.34".parse().unwrap()));
    }

    #[tokio::test]
    async fn loopback_and_private_hosts_are_refused_before_any_request() {
        let cache = ClientCache::default();
        for id in [
            "https://127.0.0.1/client.json",
            "https://[::1]/client.json",
            "https://10.0.0.8/client.json",
            "https://localhost/client.json",
        ] {
            let error = resolve(&cache, id).await.unwrap_err();
            assert!(error.0.contains("private or local"), "{id}: {}", error.0);
        }
    }

    #[test]
    fn cache_control_is_respected_within_limits() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(
            cache_duration(&headers),
            Duration::from_secs(DEFAULT_CACHE_SECS)
        );
        headers.insert(
            reqwest::header::CACHE_CONTROL,
            "public, max-age=60".parse().unwrap(),
        );
        assert_eq!(cache_duration(&headers), Duration::from_secs(60));
        headers.insert(
            reqwest::header::CACHE_CONTROL,
            "max-age=999999".parse().unwrap(),
        );
        assert_eq!(
            cache_duration(&headers),
            Duration::from_secs(MAX_CACHE_SECS)
        );
        headers.insert(reqwest::header::CACHE_CONTROL, "no-store".parse().unwrap());
        assert_eq!(cache_duration(&headers), Duration::ZERO);
    }
}
