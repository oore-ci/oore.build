use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use axum::Json;
use axum::http::StatusCode;
use oore_contract::ApiError;

use crate::session::{Ability, AbilityCheck, GateCheck, current_ability_check, record_gated};
use crate::util::api_err;

/// The token ability an instance-level `resource`/`action` pair needs.
pub fn ability_for(resource: &str, action: &str) -> Ability {
    match (resource, action) {
        (_, "read") => Ability::Read,
        ("builds", "write" | "cancel") | ("artifacts", "write") => Ability::Build,
        _ => Ability::Manage,
    }
}

const POLICY: &str = include_str!("../rbac_policy.csv");

struct ParsedPolicy {
    /// Direct allow rules: `(subject, object, action)`.
    allows: HashSet<(&'static str, &'static str, &'static str)>,
    /// Role inheritance edges (`g, child, parent`).
    inherits: HashMap<&'static str, Vec<&'static str>>,
}

impl ParsedPolicy {
    fn parse(csv: &'static str) -> anyhow::Result<Self> {
        let mut allows = HashSet::new();
        let mut inherits: HashMap<&'static str, Vec<&'static str>> = HashMap::new();
        for (index, raw_line) in csv.lines().enumerate() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let parts: Vec<&'static str> = line.split(',').map(str::trim).collect();
            match parts.as_slice() {
                ["p", sub, obj, act] => {
                    allows.insert((*sub, *obj, *act));
                }
                ["g", child, parent] => {
                    inherits.entry(*child).or_default().push(*parent);
                }
                _ => {
                    anyhow::bail!("invalid RBAC policy line {}: {raw_line}", index + 1);
                }
            }
        }
        Ok(Self { allows, inherits })
    }

    fn allows(&self, role: &str, resource: &str, action: &str) -> bool {
        if self.allows.contains(&(role, resource, action)) {
            return true;
        }
        if self.inherits.is_empty() {
            return false;
        }
        let mut stack = vec![role];
        let mut visited = HashSet::new();
        while let Some(current) = stack.pop() {
            if !visited.insert(current) {
                continue;
            }
            if let Some(parents) = self.inherits.get(current) {
                for &parent in parents {
                    if self.allows.contains(&(parent, resource, action)) {
                        return true;
                    }
                    stack.push(parent);
                }
            }
        }
        false
    }
}

fn embedded_policy() -> anyhow::Result<&'static ParsedPolicy> {
    static POLICY_CACHE: OnceLock<Result<ParsedPolicy, String>> = OnceLock::new();
    POLICY_CACHE
        .get_or_init(|| ParsedPolicy::parse(POLICY).map_err(|e| e.to_string()))
        .as_ref()
        .map_err(|e| anyhow::anyhow!("{e}"))
}

/// Static RBAC policy enforcer backed by `rbac_policy.csv`.
pub struct CasbinEnforcer {
    policy: &'static ParsedPolicy,
}

impl CasbinEnforcer {
    /// Check whether `role` is allowed to perform `action` on `resource`.
    ///
    /// Inside a request signed in with an API token, the token must also hold
    /// the ability the pair needs (see `ability_for`).
    pub async fn check(&self, role: &str, resource: &str, action: &str) -> bool {
        if !self.role_allows(role, resource, action) {
            return false;
        }
        let ability = ability_for(resource, action);
        match current_ability_check(ability) {
            AbilityCheck::Allowed => true,
            AbilityCheck::Denied => false,
            AbilityCheck::Gated => {
                record_gated(
                    ability,
                    GateCheck::Instance {
                        resource: resource.to_string(),
                        action: action.to_string(),
                    },
                );
                false
            }
        }
    }

    /// The role check alone, without the request's token. For checking the
    /// person who approves a gated call.
    pub fn role_allows(&self, role: &str, resource: &str, action: &str) -> bool {
        self.policy.allows(role, resource, action)
    }
}

/// Initialise the RBAC enforcer from the embedded policy table.
pub async fn init_enforcer() -> anyhow::Result<CasbinEnforcer> {
    Ok(CasbinEnforcer {
        policy: embedded_policy()?,
    })
}

/// Check whether `role` has permission to perform `action` on `resource`.
///
/// Returns `Ok(())` if permitted, or an HTTP 403 error if denied.
pub async fn check_permission(
    enforcer: &CasbinEnforcer,
    role: &str,
    resource: &str,
    action: &str,
) -> std::result::Result<(), (StatusCode, Json<ApiError>)> {
    if enforcer.check(role, resource, action).await {
        Ok(())
    } else {
        Err(api_err(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "You do not have permission to perform this action",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn embedded_policy_matches_role_matrix() {
        let enforcer = init_enforcer().await.unwrap();

        // Owners and admins hold full instance permissions.
        for role in ["owner", "admin"] {
            assert!(enforcer.role_allows(role, "instance_settings", "write"));
            assert!(enforcer.role_allows(role, "users", "delete"));
            assert!(enforcer.role_allows(role, "audit_logs", "read"));
            assert!(enforcer.role_allows(role, "api_tokens", "delete"));
        }

        // Developers can work with pipelines, builds, artifacts, and own API tokens,
        // but cannot mutate instance settings, users, or integrations.
        assert!(enforcer.role_allows("developer", "builds", "write"));
        assert!(enforcer.role_allows("developer", "builds", "cancel"));
        assert!(enforcer.role_allows("developer", "pipelines", "write"));
        assert!(enforcer.role_allows("developer", "api_tokens", "write"));
        assert!(!enforcer.role_allows("developer", "instance_settings", "read"));
        assert!(!enforcer.role_allows("developer", "projects", "write"));
        assert!(!enforcer.role_allows("developer", "users", "read"));

        // QA viewers have read-only access to projects/pipelines/builds/artifacts/integrations.
        assert!(enforcer.role_allows("qa_viewer", "builds", "read"));
        assert!(enforcer.role_allows("qa_viewer", "artifacts", "read"));
        assert!(!enforcer.role_allows("qa_viewer", "builds", "write"));
        assert!(!enforcer.role_allows("qa_viewer", "runners", "read"));
        assert!(!enforcer.role_allows("qa_viewer", "api_tokens", "read"));

        // Unknown roles are denied everything.
        assert!(!enforcer.role_allows("stranger", "projects", "read"));
    }

    #[test]
    fn role_inheritance_rules_resolve_transitively() {
        let policy = ParsedPolicy::parse(
            "p, base, builds, read\n\
             g, child, mid\n\
             g, mid, base\n\
             g, base, child\n",
        )
        .unwrap();
        assert!(policy.allows("child", "builds", "read"));
        assert!(!policy.allows("child", "builds", "write"));
    }
}
