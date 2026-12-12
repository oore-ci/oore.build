//! Standalone binary that prints the Oore CI OpenAPI 3.1 specification to stdout.
//!
//! Usage:
//!   cargo run -p oore-contract --features openapi --bin openapi-export --locked > apps/docs/public/openapi.json
//!
//! This is used in CI (`make gen-openapi`) to generate a static spec file that
//! the Fumadocs site bundles and serves.

use utoipa::{
    Modify, OpenApi,
    openapi::security::{Http, HttpAuthScheme, SecurityScheme},
};

/// Expands concise endpoint declarations into `#[utoipa::path]` stubs.
///
/// NOTE: `utoipa::path` ignores `#[doc = concat!(...)]`, so summaries and
/// descriptions are always passed as literal string tokens.
macro_rules! api_op {
    (@init
        tag = $tag:literal, method = $method:ident, name = $name:ident, path = $path:expr,
        summary = [$($summary:literal)?], desc = [$($desc:literal)?],
        clauses = [$($clauses:tt)*]
    ) => {
        api_op!(@clause
            { $tag, $method, $name, $path, [$($summary)?], [$($desc)?] }
            sec = [security(("bearer_auth" = [])),], params = [], body = [], res = [],
            rest = [$($clauses)*]
        );
    };

    // Clause dispatch
    (@clause
        { $tag:literal, $method:ident, $name:ident, $path:expr, [$($summary:literal)?], [$($desc:literal)?] }
        sec = [$($sec:tt)*], params = [$($params:tt)*], body = [$($body:tt)*], res = [$($res:tt)*],
        rest = []
    ) => {
        $(#[doc = $summary])?
        $(
            #[doc = ""]
            #[doc = $desc]
        )?
        #[utoipa::path($method, path = $path, tag = $tag, $($params)* $($body)* $($sec)* $($res)*)]
        pub(super) fn $name() {}
    };
    (@clause $meta:tt sec = [$($_old:tt)*], params = $p:tt, body = $b:tt, res = $r:tt, rest = [auth = public, $($rest:tt)*]) => {
        api_op!(@clause $meta sec = [], params = $p, body = $b, res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = [$($_old:tt)*], params = $p:tt, body = $b:tt, res = $r:tt, rest = [auth = [$($s:tt)*], $($rest:tt)*]) => {
        api_op!(@clause $meta sec = [security($($s)*),], params = $p, body = $b, res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $_p:tt, body = $b:tt, res = $r:tt, rest = [params = [$($p_in:tt)*], $($rest:tt)*]) => {
        api_op!(@params { $meta, $s, $b, $r, [$($rest)*] } acc = [], in = [$($p_in)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $p:tt, body = $_b:tt, res = $r:tt, rest = [body = (inline($ty:ty), $d:literal), $($rest:tt)*]) => {
        api_op!(@clause $meta sec = $s, params = $p, body = [request_body(content = inline($ty), description = $d),], res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $p:tt, body = $_b:tt, res = $r:tt, rest = [body = ($ty:ty, $d:literal, $ct:literal), $($rest:tt)*]) => {
        api_op!(@clause $meta sec = $s, params = $p, body = [request_body(content = $ty, description = $d, content_type = $ct),], res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $p:tt, body = $_b:tt, res = $r:tt, rest = [body = ($ty:ty, $d:literal), $($rest:tt)*]) => {
        api_op!(@clause $meta sec = $s, params = $p, body = [request_body(content = $ty, description = $d),], res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $p:tt, body = $_b:tt, res = $r:tt, rest = [body = $ty:ident, $($rest:tt)*]) => {
        api_op!(@clause $meta sec = $s, params = $p, body = [request_body = $ty,], res = $r, rest = [$($rest)*]);
    };
    (@clause $meta:tt sec = $s:tt, params = $p:tt, body = $b:tt, res = $_r:tt, rest = [res = [$($r_in:tt)*], $($rest:tt)*]) => {
        api_op!(@res { $meta, $s, $p, $b, [$($rest)*] } acc = [], in = [$($r_in)*]);
    };

    // Param muncher
    (@params { $meta:tt, $s:tt, $b:tt, $r:tt, $rest:tt } acc = [$($acc:tt)*], in = []) => {
        api_op!(@clause $meta sec = $s, params = [params($($acc)*),], body = $b, res = $r, rest = $rest);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [project_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("project_id" = String, Path, description = "Project ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [app_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("project_id" = String, Path, description = "App ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [build_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("build_id" = String, Path, description = "Build ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [runner_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("runner_id" = String, Path, description = "Runner ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [pipeline_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("pipeline_id" = String, Path, description = "Pipeline ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [job_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("job_id" = String, Path, description = "Build/Job ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [signing_token $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [idempotency $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [integration_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("id" = String, Path, description = "Integration ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [channel_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("id" = String, Path, description = "Channel ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [user_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("user_id" = String, Path, description = "User ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [artifact_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("artifact_id" = String, Path, description = "Artifact ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [approval_request_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("approval_request_id" = String, Path, description = "Approval request ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [environment_id $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("environment_id" = String, Path, description = "Environment ID"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [version_name $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("version_name" = String, Path, description = "App version name, such as 2.5.1"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [user_code $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("user_code" = String, Path, description = "Code the device shows, with or without the dash"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [mcp_request $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("request" = String, Path, description = "Request id from the consent page link"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [download_token $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ("token" = String, Path, description = "Signed local download token"),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [sort_dir $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)*
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
        ], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [paging $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)*
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [p($n:literal) $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ($n = String, Path),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [p($n:literal, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ($n = String, Path, description = $d),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [p($n:literal, $t:ty, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ($n = $t, Path, description = $d),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [q($n:literal, $t:ty, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ($n = $t, Query, description = $d),], in = [$($($more)*)?]);
    };
    (@params $ctx:tt acc = [$($acc:tt)*], in = [h($n:literal, $t:ty, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@params $ctx acc = [$($acc)* ($n = $t, Header, description = $d),], in = [$($($more)*)?]);
    };

    // Response muncher
    (@res { $meta:tt, $s:tt, $p:tt, $b:tt, $rest:tt } acc = [$($acc:tt)*], in = []) => {
        api_op!(@clause $meta sec = $s, params = $p, body = $b, res = [responses($($acc)*)], rest = $rest);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e400 $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 400, description = "Invalid input", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e400_req $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 400, description = "Invalid request", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e401 $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 401, description = "Unauthorized", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e401_unauth $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 401, description = "Not authenticated", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e401_setup $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 401, description = "Invalid setup session", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e401_tok $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 401, description = "Invalid or expired token", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e403 $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 403, description = "Permission denied", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e403_forb $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 403, description = "Forbidden", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e403_perm $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 403, description = "Insufficient permissions", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e403_remote $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 403, description = "Remote mode required", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e403_local $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 403, description = "Local mode required", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404 $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "Not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404_build $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "Build not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404_pipeline $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "Pipeline not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404_project $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "Project not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404_app $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "App not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e404_artifact $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 404, description = "Artifact not found", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e409_job $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 409, description = "Job is not active", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e410_artifact $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 410, description = "Artifact expired", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [e500 $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = 500, description = "Internal error", body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [runner_auth $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)*
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
        ], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [err($st:tt, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = $st, description = $d, body = ApiError),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [raw($($raw:tt)*) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* ($($raw)*),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [($st:tt, $ty:ty, $d:literal, $ct:literal) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = $st, description = $d, body = $ty, content_type = $ct),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [($st:tt, $ty:ty, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = $st, description = $d, body = $ty),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [($st:tt, $d:literal) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = $st, description = $d),], in = [$($($more)*)?]);
    };
    (@res $ctx:tt acc = [$($acc:tt)*], in = [($st:tt, $ty:ty) $(, $($more:tt)*)?]) => {
        api_op!(@res $ctx acc = [$($acc)* (status = $st, body = $ty),], in = [$($($more)*)?]);
    };
}

macro_rules! scoped_secret_ops {
    (
        list = ($list_fn:ident, $list_summary:literal, $list_desc:literal),
        create = ($create_fn:ident, $create_summary:literal, $create_desc:literal),
        rotate = ($rotate_fn:ident, $rotate_summary:literal, $rotate_desc:literal),
        delete = ($delete_fn:ident, $delete_summary:literal),
        base = $base:literal
        $(, parent = ($parent_param:literal, $parent_desc:literal))?
    ) => {
        api_op!(@init
            tag = "Secrets", method = get, name = $list_fn, path = $base,
            summary = [$list_summary], desc = [$list_desc],
            clauses = [
                $(params = [p($parent_param, $parent_desc)],)?
                res = [(200, ListSecretsResponse, "Secret names"), e403],
            ]
        );
        api_op!(@init
            tag = "Secrets", method = post, name = $create_fn, path = $base,
            summary = [$create_summary], desc = [$create_desc],
            clauses = [
                $(params = [p($parent_param, $parent_desc)],)?
                body = CreateSecretRequest,
                res = [(201, SecretResponse, "Secret created"), err(400, "Invalid name or value"), e403, err(409, "A secret with this name already exists in this scope")],
            ]
        );
        api_op!(@init
            tag = "Secrets", method = put, name = $rotate_fn, path = concat!($base, "/{name}"),
            summary = [$rotate_summary], desc = [$rotate_desc],
            clauses = [
                params = [$(p($parent_param, $parent_desc),)? p("name", "Secret name")],
                body = RotateSecretRequest,
                res = [(200, SecretResponse, "Secret rotated"), e403, err(404, "Secret not found")],
            ]
        );
        api_op!(@init
            tag = "Secrets", method = delete, name = $delete_fn, path = concat!($base, "/{name}"),
            summary = [$delete_summary], desc = [],
            clauses = [
                params = [$(p($parent_param, $parent_desc),)? p("name", "Secret name"), q("force", Option<bool>, "Delete even when Google Play publishing uses the secret")],
                res = [(200, OkResponse, "Secret deleted"), e403, err(404, "Secret not found"), err(409, "A pipeline uses the secret as its Google Play service account")],
            ]
        );
    };
}

macro_rules! release_action_op {
    (rollout, $fn_name:ident, $action:literal, $summary:literal, $desc:literal) => {
        release_action_op!(@emit $fn_name, $action, $summary, $desc, "Optional reason; `fraction` is accepted by raise only");
    };
    (policy, $fn_name:ident, $action:literal, $summary:literal, $desc:literal) => {
        release_action_op!(@emit $fn_name, $action, $summary, $desc, "Optional reason; `policy` is accepted by attach_schedule only");
    };
    (@emit $fn_name:ident, $action:literal, $summary:literal, $desc:literal, $body_desc:literal) => {
        api_op!(@init
            tag = "Releases", method = post, name = $fn_name, path = concat!("/v1/releases/{release_id}/", $action),
            summary = [$summary], desc = [$desc],
            clauses = [
                params = [idempotency, p("release_id", "Release ID")],
                body = (Option<ReleaseActionRequest>, $body_desc),
                res = [(200, Release, "Updated release"), e400, e403, e404, err(409, "Not allowed in the current state"), err(502, "The store rejected the change")],
            ]
        );
    };
}

macro_rules! define_api {
    (
        extra_paths: [$($extra_path:ident),* $(,)?],
        extra_schemas: [$($extra_schema:path),* $(,)?],
        tags: [$($tag_meta:tt),* $(,)?],
        groups: {
            $(
                tag $tag:literal {
                    $(
                        $method:ident $fn_name:ident $path:literal
                        $(=> $summary:literal $(| $desc:literal)?)?
                        $(, $ck:ident = $cv:tt)* ;
                    )*
                }
            )*
        }
    ) => {
        /// Root OpenAPI document — registers every path and schema.
        ///
        /// Schemas reachable from `paths(...)` are collected automatically by utoipa;
        /// `extra_schemas` registers standalone/SSE schemas not referenced by a path body.
        #[derive(OpenApi)]
        #[openapi(
            info(
                title = "Oore CI API",
                version = "1.0.0",
                description = "REST API for Oore CI — a self-hosted, Flutter-first mobile CI and internal app distribution platform.\n\nThe backend daemon (`oored`) exposes this API on the configured listen address. All endpoints under `/v1/` use JSON request/response bodies unless noted otherwise.\n\n## Authentication\n\n- **Setup endpoints** (`/v1/setup/*`) are token-gated by a bootstrap session token and auto-disabled after setup completes.\n- **Auth endpoints** (`/v1/auth/*`) support Local Only login, single-use local recovery in Ready External Access mode, and configured OIDC or trusted-proxy flows.\n- **Protected API endpoints** declare their session, API, or runner bearer-token requirement individually.\n- **Callbacks, webhooks, metrics, readiness, and signed-token delivery routes** use their route-specific public, state, signature, or token contract instead of a global bearer requirement.\n\n## Base URL\n\nSince Oore CI is self-hosted, the base URL is your daemon's listen address (e.g. `http://localhost:8787`).",
                license(name = "MIT", url = "https://github.com/oore-ci/oore.build/blob/master/LICENSE"),
                contact(name = "Oore CI", url = "https://oore.build"),
            ),
            servers(
                (url = "http://localhost:8787", description = "Local development (default)"),
                (url = "https://ci.example.com", description = "Self-hosted instance (replace with your URL)"),
            ),
            paths(
                $($(operations::$fn_name,)*)*
                $(operations::$extra_path,)*
            ),
            components(schemas(
                $($extra_schema,)*
            )),
            tags($($tag_meta,)*),
            modifiers(&BearerAuth),
        )]
        struct ApiDoc;

        // Utoipa attaches operation metadata to functions. These functions describe
        // the public contract only; the runtime handlers remain in `oored`.
        #[allow(dead_code)]
        mod operations {
            use oore_contract::*;

            #[derive(utoipa::ToSchema)]
            pub(super) struct ReadinessResponse {
                pub ok: bool,
                pub database: bool,
                pub migrations: bool,
                pub encryption: bool,
                /// Installed release version from the install root's `VERSION` file.
                pub version: String,
                /// Version of the running `oored` binary.
                pub package_version: String,
            }

            #[derive(serde::Deserialize, utoipa::ToSchema)]
            pub(super) struct OidcCallbackParams {
                pub code: String,
                pub state: String,
            }

            $($(
                api_op!(@init
                    tag = $tag, method = $method, name = $fn_name, path = $path,
                    summary = [$($summary)?], desc = [$($($desc)?)?],
                    clauses = [$($ck = $cv,)*]
                );
            )*)*

            scoped_secret_ops!(
                list = (list_instance_secrets, "List instance secrets", "Returns secret names and timestamps. Values are never returned. Requires instance settings read access."),
                create = (create_instance_secret, "Create instance secret", "Stores an encrypted value. The response never contains it. Requires instance settings write access."),
                rotate = (rotate_instance_secret, "Rotate instance secret", "Replaces the stored value. Requires instance settings write access."),
                delete = (delete_instance_secret, "Delete instance secret"),
                base = "/v1/secrets"
            );
            scoped_secret_ops!(
                list = (list_project_secrets, "List project secrets", "Returns secret names and timestamps. Values are never returned. Requires project read access."),
                create = (create_project_secret, "Create project secret", "Stores an encrypted value. The response never contains it. Requires the manage pipelines project permission."),
                rotate = (rotate_project_secret, "Rotate project secret", "Replaces the stored value. Requires the manage pipelines project permission."),
                delete = (delete_project_secret, "Delete project secret"),
                base = "/v1/projects/{project_id}/secrets",
                parent = ("project_id", "Project ID")
            );
            scoped_secret_ops!(
                list = (list_pipeline_secrets, "List pipeline secrets", "Returns secret names and timestamps. Values are never returned. Requires project read access."),
                create = (create_pipeline_secret, "Create pipeline secret", "Stores an encrypted value. The response never contains it. Requires the manage pipelines project permission."),
                rotate = (rotate_pipeline_secret, "Rotate pipeline secret", "Replaces the stored value. Requires the manage pipelines project permission."),
                delete = (delete_pipeline_secret, "Delete pipeline secret"),
                base = "/v1/pipelines/{pipeline_id}/secrets",
                parent = ("pipeline_id", "Pipeline ID")
            );

            release_action_op!(rollout, raise_release, "raise", "Raise rollout", "Raises the rollout to `fraction`, or to the next policy step. Raising to 1 completes the release. Requires maintainer. Writes history, an audit log entry, and a release event.");
            release_action_op!(rollout, pause_release, "pause", "Pause rollout", "Stops scheduled steps. Requires developer or maintainer. Writes history, an audit log entry, and a release event.");
            release_action_op!(rollout, resume_release, "resume", "Resume rollout", "Resumes a paused or halted release; the next step is one interval away. Requires maintainer. Writes history, an audit log entry, and a release event.");
            release_action_op!(rollout, halt_release, "halt", "Halt rollout", "Halts the rollout at the store. A halted release never advances until resumed. Requires developer or maintainer. Writes history, an audit log entry, and a release event.");
            release_action_op!(rollout, complete_release, "complete", "Complete rollout", "Rolls out to 100%. Requires maintainer. Writes history, an audit log entry, and a release event.");
            release_action_op!(rollout, approve_release, "approve", "Approve release", "Records the maintainer approval required by the release policy. Writes history, an audit log entry, and a release event.");
            release_action_op!(policy, retry_release, "retry", "Check the store again", "Reads App Store Connect on the next monitor pass, for a blocked release or one waiting on Apple. Requires developer or maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, release_now_release, "release_now", "Release the approved version now", "Asks App Store Connect to release a version App Review approved and that waits for a manual or scheduled release. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, resubmit_release, "resubmit", "Resubmit for review", "Submits a rejected App Store version for App Review again, with the build it has. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, pull_from_review_release, "pull_from_review", "Pull from review", "Takes the App Store version out of App Review, waiting or in review, or approved and not yet released. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, mark_sent_for_review_release, "mark_sent_for_review", "Mark sent for review", "Records that a Play release held in Play Console was sent for review there. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, mark_rejected_release, "mark_rejected", "Mark rejected", "Records that Google Play rejected a release Play Console held for review. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, attach_schedule_release, "attach_schedule", "Attach a rollout schedule", "Hands a Play rollout's steps to Oore with `policy`, also for a release made outside Oore. Requires maintainer. Writes history and an audit log entry.");
            release_action_op!(policy, detach_schedule_release, "detach_schedule", "Detach the rollout schedule", "Stops Oore stepping the rollout; it stays where it is until changed. Requires maintainer. Writes history and an audit log entry.");
        }
    };
}

struct BearerAuth;

impl Modify for BearerAuth {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        openapi
            .components
            .get_or_insert_with(Default::default)
            .add_security_scheme(
                "bearer_auth",
                SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer)),
            );
    }
}

fn main() {
    let spec = ApiDoc::openapi()
        .to_pretty_json()
        .expect("failed to serialize OpenAPI spec");
    println!("{spec}");
}

define_api! {
    extra_paths: [
        list_instance_secrets, create_instance_secret, rotate_instance_secret, delete_instance_secret,
        list_project_secrets, create_project_secret, rotate_project_secret, delete_project_secret,
        list_pipeline_secrets, create_pipeline_secret, rotate_pipeline_secret, delete_pipeline_secret,
        raise_release, pause_release, resume_release, halt_release, complete_release, approve_release,
        retry_release, release_now_release, resubmit_release, pull_from_review_release,
        mark_sent_for_review_release, mark_rejected_release, attach_schedule_release, detach_schedule_release,
    ],
    extra_schemas: [
        oore_contract::IntegrationStatus,
        oore_contract::BuildChangedEvent,
        oore_contract::RunnerChangedEvent,
        oore_contract::ReleaseChangedEvent,
        oore_contract::EventStreamReady,
        oore_contract::EventStreamResync,
    ],
    tags: [
        (name = "Health", description = "Health check endpoint"),
        (name = "Setup", description = "Initial instance setup flow (bootstrap token → mode-aware owner creation). Auto-disabled after setup completes."),
        (name = "Auth", description = "Mode-aware authentication and session management. Enabled only after setup is complete."),
        (name = "Users", description = "User management — invite, list, update roles, disable/re-enable."),
        (name = "Instance Settings", description = "Instance-wide configuration — artifact storage, key storage preferences."),
        (name = "Retention Policy", description = "Build retention and cleanup — automatic cleanup of old builds and artifacts based on age, count, or size policies."),
        (name = "Integrations", description = "SCM integrations — local git, GitHub App, and GitLab."),
        (name = "Projects", description = "Project CRUD — each project groups one or more pipelines."),
        (name = "Project Members", description = "Per-project role assignments for granular RBAC."),
        (name = "Pipelines", description = "Pipeline configuration — build platforms, commands, triggers, concurrency."),
        (name = "Pipeline Publishing", description = "Store publishing settings. The runner uploads from its own host after a successful build."),
        (name = "App Stores", description = "Google Play and App Store Connect, connected once per app. The app's pipelines upload with these connections and only pick a track."),
        (name = "Store Credentials", description = "App Store Connect API keys shared by every pipeline of the instance. Private keys are encrypted at rest and never returned."),
        (name = "Secrets", description = "Write-only secrets scoped to the instance, a project or a pipeline. Values are encrypted at rest, referenced as ${{ secrets.NAME }} and never returned."),
        (name = "Pipeline Signing", description = "Code signing configuration — Android keystores, iOS certificates/profiles."),
        (name = "Builds", description = "Build lifecycle — queue, list, detail, cancel."),
        (name = "Releases", description = "Store releases — staged rollout records with pause, halt, resume, complete and approval."),
        (name = "Environments", description = "Release environments on a project, such as internal, beta and production, and promotion of a build between them without a new build."),
        (name = "Runners", description = "Build runner management — register, heartbeat, job claim/status."),
        (name = "Build Logs", description = "Build log ingestion and retrieval — append, paginated fetch, SSE streaming."),
        (name = "Events", description = "Live build, runner and release changes over SSE."),
        (name = "Artifacts", description = "Build artifact management — upload, list, download via signed URLs."),
        (name = "Notification Channels", description = "Outbound notification channel configuration — webhook, Mattermost."),
        (name = "Audit Logs", description = "Read-only audit trail of all user and system actions."),
        (name = "API Tokens", description = "API token management — create, list, and revoke tokens for programmatic access."),
        (name = "Approval Requests", description = "Calls that wait for a person (\"ask a person first\"). A token can mark abilities with `approval_abilities`. A POST, PUT, PATCH or DELETE that needs one of them does not run: it answers 202 with an `ApprovalRequest` and a `Location` header. After a person approves it, the call runs once as the token and its answer is kept on the request."),
        (name = "Webhooks", description = "Incoming webhook receivers for GitHub and GitLab."),
        (name = "System", description = "Daemon runtime and metrics."),
        (name = "Testers", description = "Getting builds to testers: latest-build install links, tester groups, sends, installs, feedback, device registration and browser push."),
        (name = "Scoped Download Tokens", description = "Time-limited share tokens and token-authorized artifact delivery."),
    ],
    groups: {
        tag "Health" {
            get healthz "/healthz" => "Health check" | "Returns daemon build metadata when the daemon is running.",
                auth = public,
                res = [(200, HealthResponse, "Daemon is healthy")];
            get readyz "/readyz" => "Readiness check" | "Reports whether the database, migrations, and runtime encryption key are\nready to serve requests.",
                auth = public,
                res = [(200, ReadinessResponse, "Daemon dependencies are ready"), (503, ReadinessResponse, "One or more daemon dependencies are unavailable")];
            get get_openapi_spec "/v1/openapi.json" => "Get this daemon's OpenAPI spec" | "The API contract this daemon was built from, so tools read the\noperations of the version they talk to. No sign-in needed.",
                auth = public,
                res = [(200, Object, "OpenAPI 3.1 document")];
            get get_instance_meta "/v1/meta" => "Get instance details for tools" | "Setup state, sign-in mode and the optional API features this daemon\nhas, such as `diagnosis`, `log_filters`, `build_wait`, `idempotency`,\n`event_replay` and `mcp` (present while the MCP server is on). `features` grows\nwithout a spec change; ignore strings you do not know. `version` and\n`channel` are only sent to a signed-in caller. No sign-in needed.",
                auth = [(), ("bearer_auth" = [])],
                res = [(200, InstanceMeta, "Instance details"), e500];
        }
        tag "Setup" {
            get get_setup_status "/v1/public/setup-status" => "Get setup status" | "Returns the current setup state and instance ID. This endpoint is\nalways public and contains no sensitive information.",
                auth = public,
                res = [(200, SetupStatus, "Current setup status"), e500];
            post frontend_pair "/v1/frontend/pair" => "Exchange a frontend pairing code" | "Exchanges a short-lived, single-use code created by `oore frontend invite`\nfor the backend trusted-proxy proof and configured identity header. This\nendpoint accepts requests only from configured trusted-proxy peer CIDRs.",
                auth = public,
                body = FrontendPairRequest,
                res = [(200, FrontendPairResponse, "Frontend paired with backend"), err(401, "Invalid, expired, or consumed pairing code"), err(403, "Request peer is not allowlisted"), err(409, "Backend setup or trusted proxy configuration is incomplete"), e500];
            post verify_bootstrap_token "/v1/setup/bootstrap-token/verify" => "Verify bootstrap token" | "Exchanges a one-time bootstrap token (generated by the CLI) for a\nsetup session token. Rate-limited: 5 failed attempts per token hash\ntriggers lockout.",
                auth = public,
                body = BootstrapTokenVerifyRequest,
                res = [(200, BootstrapTokenVerifyResponse, "Token verified, session created"), err(401, "Invalid token"), err(409, "Setup already complete"), err(410, "Token expired or consumed"), err(429, "Too many failed attempts")];
            post setup_preferences "/v1/setup/preferences" => "Persist setup mode preferences" | "Stores setup-time runtime mode and remote auth mode before owner creation.",
                body = SetupPreferencesRequest,
                res = [(200, SetupPreferencesResponse, "Setup preferences saved"), e401_setup, err(409, "Setup already complete or owner already created")];
            post configure_oidc "/v1/setup/oidc/configure" => "Configure OIDC provider" | "Performs OIDC discovery on the provided issuer URL and stores the\nprovider configuration. Requires a valid setup session.",
                body = OidcConfigureRequest,
                res = [(200, OidcConfigureResponse, "OIDC provider configured"), err(400, "Invalid input or discovery failed"), e401_setup, err(409, "Invalid state or already configured")];
            post setup_trusted_proxy_configure "/v1/setup/trusted-proxy/configure" => "Configure trusted proxy auth during setup" | "Upserts trusted proxy settings for remote trusted-proxy mode, including\nthe expected initial owner email.",
                body = SetupTrustedProxyConfigureRequest,
                res = [(200, SetupTrustedProxyConfigureResponse, "Trusted proxy setup configured"), err(400, "Invalid owner/header/CIDR/secret input"), e401_setup, err(403, "Not in remote trusted-proxy mode"), err(409, "Setup already complete or owner already created")];
            post setup_oidc_start "/v1/setup/owner/start-oidc" => "Start owner OIDC flow" | "Initiates the OIDC authorization code flow to create the instance owner.\nReturns an authorization URL for the frontend to redirect to.",
                body = SetupOidcStartRequest,
                res = [(200, SetupOidcStartResponse, "Authorization URL generated"), err(400, "Invalid redirect URI"), e401_setup, err(409, "Invalid state"), err(429, "Too many pending auth requests")];
            post setup_oidc_verify "/v1/setup/owner/verify-oidc" => "Verify owner OIDC callback" | "Completes the setup OIDC flow by exchanging the authorization code\nfor tokens and creating the owner account.",
                body = SetupOidcVerifyRequest,
                res = [(200, SetupOidcVerifyResponse, "Owner created"), err(400, "Invalid state or expired auth"), e401_setup, err(409, "Invalid state")];
            post setup_owner_claim_trusted_proxy "/v1/setup/owner/claim-trusted-proxy" => "Claim owner identity from trusted proxy headers" | "Creates the owner record from trusted proxy identity headers after the\nproxy-authenticated email matches the configured setup owner email.",
                res = [(200, SetupTrustedProxyClaimOwnerResponse, "Owner created from trusted proxy identity"), err(401, "Invalid setup session or missing/invalid identity header"), err(403, "Not in trusted-proxy mode, untrusted proxy peer, or owner email mismatch"), err(409, "Invalid setup state")];
            post setup_local_owner_create "/v1/setup/local-owner/create" => "Create local owner (local mode)" | "Creates the setup owner without OIDC when runtime mode is `local`.",
                body = SetupLocalOwnerCreateRequest,
                res = [(200, SetupLocalOwnerCreateResponse, "Owner created"), err(400, "Invalid owner email"), e401_setup, err(403, "Remote mode enabled"), err(409, "Invalid setup state")];
            post complete_setup "/v1/setup/complete" => "Complete setup" | "Finalises the setup flow, transitions state to `ready`, inserts the\nowner into the users table, and clears the setup session.",
                res = [(200, SetupCompleteResponse, "Setup complete"), e401_setup, err(409, "Invalid state")];
            get get_setup_summary "/v1/setup/summary" => "Get setup summary" | "Returns a summary of current setup configuration. Requires a valid\nsetup session.",
                res = [(200, SetupSummaryResponse, "Setup summary"), e401_setup];
        }
        tag "Auth" {
            get oidc_start "/v1/auth/oidc/start" => "Start OIDC login" | "Initiates the OIDC authorization code flow for user login.\nOnly available after setup is complete.",
                auth = public,
                params = [q("redirect_uri", String, "Frontend callback URL")],
                res = [(200, OidcStartResponse, "Authorization URL generated"), err(400, "Invalid redirect URI"), err(409, "Setup not complete")];
            post oidc_callback "/v1/auth/oidc/callback" => "OIDC callback" | "Exchanges the authorization code for tokens and creates a session.",
                auth = public,
                body = (inline(OidcCallbackParams), "Authorization code and state from OIDC provider"),
                res = [(200, OidcCallbackResponse, "Session created"), err(400, "Invalid state or code"), err(403, "User not authorized")];
            post local_login "/v1/auth/local/login" => "Local login and recovery" | "In Local Only mode, creates a loopback local session and may auto-finalize\nfirst-run owner bootstrap. In Ready External Access mode, every request\nrequires a short-lived, single-use recovery capability minted by the\nlocal `oore recovery` command over the daemon's Unix management socket.\nTCP loopback and forwarding headers do not grant recovery authority.",
                auth = public,
                body = LocalLoginRequest,
                res = [(200, LocalLoginResponse, "Session created"), err(400, "Email required or invalid input"), err(403, "Blocked by mode policy, source policy, or missing/invalid recovery capability")];
            post trusted_proxy_login "/v1/auth/trusted-proxy/login" => "Trusted proxy login" | "Creates a session from trusted proxy identity headers when remote auth\nmode is configured to trusted proxy.",
                auth = public,
                res = [(200, LocalLoginResponse, "Session created"), err(401, "Identity header missing or invalid"), err(403, "Untrusted peer, disabled user, or user missing"), err(409, "Setup incomplete")];
            post logout "/v1/auth/logout" => "Logout" | "Invalidates the current session.",
                res = [(200, LogoutResponse, "Logged out")];
            post start_device_login "/v1/auth/device/start" => "Start sign-in from another device" | "Starts the device flow `oore login` uses on a machine without a\nbrowser session. Show `user_code` and `verification_url` to the\nperson, then poll `POST /v1/auth/device/token` every `interval`\nseconds. No sign-in needed. Rate limited per address.",
                auth = public,
                body = StartDeviceLoginRequest,
                res = [(200, StartDeviceLoginResponse, "Codes issued"), err(409, "Setup is not complete"), err(429, "Too many sign-in requests")];
            post poll_device_login "/v1/auth/device/token" => "Poll sign-in from another device" | "Answers 400 with code `authorization_pending` until a person approves\nthe code, `slow_down` when polled faster than `interval`,\n`access_denied` when the person denied it and `expired_token` when the\ncode expired or was already used. After approval, the first poll\nanswers the new API token, once. No sign-in needed.",
                auth = public,
                body = DeviceLoginTokenRequest,
                res = [(200, CreateApiTokenResponse, "Approved: the new API token, shown once"), err(400, "authorization_pending, slow_down, access_denied, expired_token or invalid_device_code"), err(429, "Too many polls from this address")];
            get get_device_login "/v1/auth/device/requests/{user_code}" => "Get a device sign-in request" | "Looks up a device sign-in request by the code the device shows, for\nthe approval page. Needs a browser session, not an API token.",
                params = [user_code],
                res = [(200, DeviceLoginRequestSummary, "The request"), e401, err(403, "Signed in with an API token, or not allowed to create tokens"), err(404, "No such code")];
            post approve_device_login "/v1/auth/device/requests/{user_code}/approve" => "Approve a device sign-in request" | "Gives the device an API token of yours with the abilities, apps and\nexpiry chosen here, never more than your own. The device receives it\non its next poll. Needs a browser session, not an API token.",
                params = [user_code],
                body = ApproveDeviceLoginRequest,
                res = [(200, DeviceLoginRequestSummary, "Approved"), err(400, "Invalid abilities, apps or expiry"), e401, err(403, "Signed in with an API token, or asking for more than you have"), err(404, "No such code"), err(409, "Already approved, denied or expired")];
            post deny_device_login "/v1/auth/device/requests/{user_code}/deny" => "Deny a device sign-in request" | "The device's next poll answers `access_denied`. Needs a browser\nsession, not an API token.",
                params = [user_code],
                res = [(200, DeviceLoginRequestSummary, "Denied"), e401, err(403, "Signed in with an API token"), err(404, "No such code"), err(409, "Already approved, denied or expired")];
            get get_mcp_oauth_request "/v1/mcp/oauth/requests/{request}" => "Get a chat client's request to connect" | "Looks up a request a chat client made through OAuth to connect to\nthe MCP server, for the consent page. `request` comes from the\nconsent page link. Needs a browser session, not an API token, and\nMCP turned on.",
                params = [mcp_request],
                res = [(200, McpOAuthRequestSummary, "The request"), e401, err(403, "Signed in with an API token, or not allowed to create tokens"), err(404, "No such request, or MCP is off")];
            post approve_mcp_oauth_request "/v1/mcp/oauth/requests/{request}/approve" => "Approve a chat client's request to connect" | "Gives the client a single-use authorization code, which it trades\nfor an API token of yours with the abilities, apps and expiry chosen\nhere, never more than your own. Send the browser to `redirect_to`.\nNeeds a browser session, not an API token.",
                params = [mcp_request],
                body = ApproveMcpOAuthRequest,
                res = [(200, McpOAuthDecision, "Approved"), err(400, "Invalid abilities, apps or expiry"), e401, err(403, "Signed in with an API token, or asking for more than you have"), err(404, "No such request, or MCP is off"), err(409, "Already approved, denied or expired")];
            post deny_mcp_oauth_request "/v1/mcp/oauth/requests/{request}/deny" => "Deny a chat client's request to connect" | "Send the browser to `redirect_to`, which tells the client\n`access_denied`. Needs a browser session, not an API token.",
                params = [mcp_request],
                res = [(200, McpOAuthDecision, "Denied"), e401, err(403, "Signed in with an API token"), err(404, "No such request, or MCP is off"), err(409, "Already approved, denied or expired")];
        }
        tag "Users" {
            get get_me "/v1/users/me" => "Get current user" | "Returns the profile of the currently authenticated user.",
                res = [(200, UserProfileResponse, "User profile"), e401_unauth];
            get list_users "/v1/users" => "List users" | "Returns all users. Requires `owner` or `admin` role.",
                params = [q("q", Option<String>, "Search users"), sort_dir, paging, q("kind", Option<UserKind>, "Only people, or only service accounts")],
                res = [(200, ListUsersResponse, "User list"), e403_forb];
            post invite_user "/v1/users/invite" => "Invite user" | "Creates a new user with `invited` status. Requires `owner` or `admin` role.",
                body = InviteUserRequest,
                res = [(201, InviteUserResponse, "User invited"), e400, e403_forb, err(409, "User already exists")];
            post create_service_account "/v1/service-accounts" => "Create service account" | "Creates a service account: an account that cannot sign in, owns API\ntokens and has a role and app memberships like a person. Change its\nrole, disable or re-enable it with the user endpoints. Disabling it\nrevokes all its tokens. Requires `owner` or `admin`; only the owner\ncan make an admin.",
                body = CreateServiceAccountRequest,
                res = [(201, CreateServiceAccountResponse, "Service account created"), e400, e403_forb, err(409, "A service account with this name exists")];
            patch update_user_role "/v1/users/{user_id}/role" => "Update user role" | "Changes a user's role. Requires `owner` or `admin` role.",
                params = [user_id],
                body = UpdateUserRoleRequest,
                res = [(200, UpdateUserRoleResponse, "Role updated"), e403_forb, err(404, "User not found")];
            delete delete_user "/v1/users/{user_id}" => "Delete user" | "Soft-deletes a user. Requires `owner` or `admin` role.",
                params = [user_id],
                res = [(200, OkResponse, "User deleted"), err(400, "Cannot delete the current user"), e403_forb, err(404, "User not found")];
            post re_enable_user "/v1/users/{user_id}/enable" => "Re-enable user" | "Re-enables a previously disabled user.",
                params = [user_id],
                res = [(200, ReEnableUserResponse, "User re-enabled"), e403_forb, err(404, "User not found")];
            get get_notification_preferences "/v1/users/me/notification-preferences" => "Get my notification preferences",
                res = [(200, NotificationPreferencesResponse, "Notification preferences")];
            put update_notification_preferences "/v1/users/me/notification-preferences" => "Update my notification preferences",
                body = NotificationPreferences,
                res = [(200, NotificationPreferencesResponse, "Saved preferences"), e400];
            get get_inbox "/v1/users/me/inbox" => "Get my inbox" | "Approvals I can give, my failed builds and release changes of apps I\npinned, from the last 7 days.",
                res = [(200, InboxResponse, "Inbox")];
            get get_weekly_digest "/v1/users/me/digest" => "Get my weekly digest",
                res = [(200, WeeklyDigest, "The last 7 days of my apps")];
            post send_weekly_digest "/v1/users/me/digest/send" => "Email my weekly digest now",
                res = [(202, "Queued"), err(409, "No email channel to send through")];
        }
        tag "Instance Settings" {
            get get_artifact_storage_settings "/v1/settings/artifact-storage" => "Get artifact storage settings",
                res = [(200, ArtifactStorageSettingsResponse, "Current storage settings")];
            put update_artifact_storage_settings "/v1/settings/artifact-storage" => "Update artifact storage settings" | "Configure the storage backend for build artifacts (local, S3, or R2).",
                body = UpdateArtifactStorageSettingsRequest,
                res = [(200, ArtifactStorageSettingsResponse, "Storage settings updated"), err(400, "Invalid configuration")];
            get get_ai_settings "/v1/settings/ai" => "Get AI settings" | "Whether failed builds can be explained by a language model, the\nprovider and model, and whether a key is stored. Never returns the key.",
                res = [(200, AiSettings, "AI settings"), e403_forb];
            put update_ai_settings "/v1/settings/ai" => "Update AI settings" | "Owner only, since turning it on sends build log excerpts to the\nprovider. Absent fields keep their value; an empty `api_key` removes\nthe stored key.",
                body = UpdateAiSettingsRequest,
                res = [(200, AiSettings, "AI settings updated"), e400, err(403, "Owner only")];
            post test_ai_settings "/v1/settings/ai/test" => "Test AI settings" | "Makes one short call to the configured provider and reports whether\nit answered. Works while the feature is off, so the key can be checked\nbefore turning it on.",
                res = [(200, AiSettingsTestResponse, "Test result; `ok` false with `code` when the provider failed"), err(400, "Not configured"), err(403, "Owner only")];
            get get_instance_preferences "/v1/settings/preferences" => "Get instance preferences",
                res = [(200, InstancePreferencesResponse, "Current preferences")];
            put update_instance_preferences "/v1/settings/preferences" => "Update instance preferences" | "Update instance-wide preferences (e.g. key storage mode).",
                body = UpdateInstancePreferencesRequest,
                res = [(200, InstancePreferencesResponse, "Preferences updated"), err(400, "External Access preflight failed or unsupported values"), err(403, "Owner-only mode change attempted by non-owner")];
            get get_external_access_network_settings "/v1/settings/external-access/network" => "Get External Access network settings" | "Returns effective public URL and allowed frontend origins used by External Access checks.",
                res = [(200, ExternalAccessNetworkSettingsResponse, "External Access network settings"), e403_forb];
            put update_external_access_network_settings "/v1/settings/external-access/network" => "Update External Access network settings" | "Owner-only update for public URL and allowed frontend origins.",
                body = UpdateExternalAccessNetworkSettingsRequest,
                res = [(200, ExternalAccessNetworkSettingsResponse, "External Access network settings updated"), err(400, "Invalid configuration"), err(403, "Owner-only or loopback-only restriction violated")];
            get get_external_access_trusted_proxy_settings "/v1/settings/external-access/trusted-proxy" => "Get trusted proxy runtime settings",
                res = [(200, TrustedProxySettingsResponse, "Trusted proxy settings"), e403_forb];
            put update_external_access_trusted_proxy_settings "/v1/settings/external-access/trusted-proxy" => "Update trusted proxy runtime settings",
                body = UpdateTrustedProxySettingsRequest,
                res = [(200, TrustedProxySettingsResponse, "Trusted proxy settings updated"), err(400, "Invalid header/CIDR/secret input"), err(403, "Owner-only or loopback-only restriction violated")];
            get get_external_access_preflight "/v1/settings/external-access/preflight" => "Get External Access preflight readiness" | "Returns check-by-check readiness required before enabling External Access (`runtime_mode=remote`).",
                res = [(200, ExternalAccessPreflightResponse, "External Access preflight result")];
            get get_external_access_oidc "/v1/settings/external-access/oidc" => "Get current OIDC configuration for External Access" | "Returns the current runtime OIDC provider configuration (issuer, client ID,\ndiscovered endpoints). Never exposes the client secret.",
                res = [(200, GetExternalAccessOidcResponse, "Current OIDC configuration"), err(404, "OIDC not configured"), err(409, "Setup not ready")];
            put configure_external_access_oidc "/v1/settings/external-access/oidc" => "Configure OIDC for External Access" | "Owner-only endpoint to configure runtime OIDC after setup is complete.\nPerforms provider discovery and stores issuer/client settings.",
                body = ConfigureExternalAccessOidcRequest,
                res = [(200, ConfigureExternalAccessOidcResponse, "OIDC configured for External Access"), err(400, "Invalid input or OIDC discovery failure"), err(403, "Owner-only operation"), err(409, "Setup state does not allow runtime OIDC configuration")];
            post test_oidc_connection "/v1/settings/external-access/oidc/test-connection" => "Test OIDC provider connection" | "Owner-only endpoint to test OIDC provider discovery without committing changes.\nValidates that the issuer URL is reachable and returns discovered endpoints.",
                body = TestOidcConnectionRequest,
                res = [(200, TestOidcConnectionResponse, "Connection test succeeded"), err(400, "Invalid input or OIDC discovery failure"), err(403, "Owner-only operation")];
        }
        tag "Retention Policy" {
            get get_retention_policy "/v1/settings/retention" => "Get global retention policy",
                res = [(200, RetentionPolicyResponse, "Current retention policy")];
            put update_retention_policy "/v1/settings/retention" => "Update global retention policy",
                body = UpdateRetentionPolicyRequest,
                res = [(200, RetentionPolicyResponse, "Policy updated")];
            get get_retention_last_cleanup "/v1/settings/retention/last-cleanup" => "Get last cleanup summary",
                res = [(200, RetentionCleanupSummaryResponse, "Last cleanup summary")];
            get get_project_retention "/v1/projects/{project_id}/retention" => "Get project retention (effective policy merged with overrides)",
                params = [project_id],
                res = [(200, EffectiveProjectRetentionResponse, "Effective project retention")];
            put update_project_retention "/v1/projects/{project_id}/retention" => "Update project retention override",
                params = [project_id],
                body = UpdateProjectRetentionOverrideRequest,
                res = [(200, EffectiveProjectRetentionResponse, "Override updated")];
            delete delete_project_retention "/v1/projects/{project_id}/retention" => "Delete project retention override (revert to global)",
                params = [project_id],
                res = [(200, EffectiveProjectRetentionResponse, "Override removed")];
        }
        tag "Integrations" {
            get list_integrations "/v1/integrations" => "List integrations" | "Returns all SCM integrations, optionally filtered by provider.",
                params = [q("provider", Option<String>, "Filter by SCM provider (github, gitlab)"), q("q", Option<String>, "Search integrations"), sort_dir, q("limit", Option<i64>, "Page size (default 20)"), q("offset", Option<i64>, "Page offset (default 0)")],
                res = [(200, ListIntegrationsResponse, "Integration list")];
            get get_integration "/v1/integrations/{id}" => "Get integration detail",
                params = [integration_id],
                res = [(200, IntegrationDetailResponse, "Integration detail"), e404];
            delete delete_integration "/v1/integrations/{id}" => "Delete integration",
                params = [integration_id],
                res = [(200, OkResponse, "Integration deleted"), e404, err(409, "Integration has active builds")];
            get list_operator_incidents "/v1/operator-incidents" => "List durable operator incidents for the current source manager",
                params = [q("status", Option<String>, "Filter by open or resolved status"), q("resource_id", Option<String>, "Filter by affected resource ID")],
                res = [(200, ListOperatorIncidentsResponse, "Operator incident list"), err(403, "Manage Sources permission required")];
            post mark_operator_incident_read "/v1/operator-incidents/{id}/read" => "Mark one targeted operator incident notification as read",
                params = [p("id", "Incident ID")],
                res = [(200, OperatorIncident, "Updated operator incident"), err(404, "Notification not found")];
            get list_repositories "/v1/integrations/{id}/repositories" => "List integration repositories",
                params = [integration_id, q("q", Option<String>, "Search repositories"), paging],
                res = [(200, ListRepositoriesResponse, "Repository list")];
            get list_source_repositories "/v1/integration-repositories" => "Search repositories across integrations",
                params = [q("q", Option<String>, "Search repositories"), paging],
                res = [(200, ListSourceRepositoriesResponse, "Source repository list")];
            get repository_avatar "/v1/integration-repositories/{id}/avatar" => "Fetch a private GitLab repository avatar through Oore",
                params = [p("id", "Integration repository ID")],
                res = [(200, BinaryPayload, "Repository avatar image", "image/*"), err(404, "Avatar not found"), err(502, "GitLab avatar unavailable")];
            get list_installations "/v1/integrations/{id}/installations" => "List integration installations",
                params = [integration_id],
                res = [(200, ListInstallationsResponse, "Installation list")];
            post sync_installations "/v1/integrations/{id}/installations" => "Sync integration installations" | "- **GitHub**: Fetches GitHub App installations and syncs their repositories.\n- **GitLab**: Refreshes accessible projects for linked accounts and syncs them as repositories.",
                params = [integration_id],
                body = SyncInstallationsRequest,
                res = [(200, SyncInstallationsResponse, "Installations synced"), e403_remote];
            post github_start "/v1/integrations/github/start" => "Start GitHub App creation" | "Returns a URL to navigate the browser to for GitHub App manifest creation.",
                body = GitHubAppStartRequest,
                res = [(200, GitHubAppStartResponse, "GitHub App creation URL"), e403_remote];
            post github_complete "/v1/integrations/github/complete" => "Complete GitHub App creation" | "Finalises the GitHub App manifest flow after the redirect back from GitHub.",
                body = GitHubAppCompleteRequest,
                res = [(200, GitHubAppCompleteResponse, "GitHub App created"), e403_remote];
            get github_create_page "/v1/integrations/github/create" => "Open the GitHub App manifest flow" | "Serves the browser form that creates a GitHub App. The sealed `state`\nquery value authenticates the flow; no session bearer token is used.",
                auth = public,
                params = [q("state", String, "Sealed GitHub manifest-flow state")],
                res = [(200, String, "GitHub App creation page", "text/html"), (400, "Missing or invalid query parameters")];
            get github_callback "/v1/integrations/github/callback" => "Complete the GitHub App manifest callback" | "Exchanges GitHub's manifest code, stores the integration, and redirects\nthe browser. Callback errors are rendered as HTML.",
                auth = public,
                params = [q("code", Option<String>, "GitHub manifest conversion code"), q("state", Option<String>, "Sealed GitHub manifest-flow state")],
                res = [(200, String, "Callback error page", "text/html"), (303, "Redirect to GitHub installation or the configured frontend")];
            get github_installed "/v1/integrations/github/installed" => "Complete the GitHub App installation callback" | "Consumes the optional sealed install-state cookie, synchronizes the\ninstallation when authorized, and serves a browser redirect page.",
                auth = public,
                params = [q("installation_id", Option<i64>, "GitHub installation ID"), q("setup_action", Option<String>, "GitHub installation action"), h("Cookie", Option<String>, "Optional sealed oore_gh_install_state cookie")],
                res = [(200, String, "GitHub installation completion page", "text/html"), (400, "Invalid query parameters")];
            post gitlab_start "/v1/integrations/gitlab/start" => "Start GitLab integration" | "Creates a GitLab integration with OAuth or personal token auth.",
                body = GitLabStartRequest,
                res = [(200, GitLabCompleteResponse, "GitLab integration created"), e403_remote];
            post gitlab_authorize "/v1/integrations/gitlab/authorize" => "Get GitLab OAuth authorization URL",
                body = GitLabAuthorizeRequest,
                res = [(200, GitLabAuthorizeResponse, "Authorization URL"), e403_remote];
            get gitlab_callback "/v1/integrations/gitlab/callback" => "Complete the GitLab OAuth callback" | "Exchanges GitLab's authorization code and redirects the browser.\nCallback errors are rendered as HTML.",
                auth = public,
                params = [q("code", Option<String>, "GitLab authorization code"), q("state", Option<String>, "Sealed GitLab OAuth state"), q("error", Option<String>, "GitLab OAuth error code"), q("error_description", Option<String>, "GitLab OAuth error description")],
                res = [(200, String, "Callback error page", "text/html"), (303, "Redirect to the configured frontend")];
            post check_gitlab_personal_token "/v1/integrations/{id}/gitlab-token/check" => "Check a saved GitLab personal access token",
                params = [integration_id],
                res = [(200, GitLabCredentialStatusResponse, "Token status"), err(400, "Source does not use a personal access token"), err(404, "GitLab source not found")];
            put replace_gitlab_personal_token "/v1/integrations/{id}/gitlab-token" => "Replace a saved GitLab personal access token",
                params = [integration_id],
                body = ReplaceGitLabTokenRequest,
                res = [(200, GitLabCredentialStatusResponse, "Replacement token status"), err(400, "Token rejected or required scopes are missing"), err(404, "GitLab source not found"), err(409, "Token belongs to another account or saved credentials are missing"), err(502, "GitLab could not validate the token")];
            post rotate_gitlab_repository_webhook_secret "/v1/integration-repositories/{id}/gitlab-webhook-secret" => "Generate or rotate a repository-scoped GitLab webhook token",
                params = [p("id", "Integration repository ID")],
                res = [(200, GitLabRepositoryWebhookSecretResponse, "One-time webhook token"), err(403, "Integration write permission or Remote mode required"), err(404, "Active GitLab repository not found")];
            post create_local_git_integration "/v1/integrations/local-git" => "Create local git integration",
                body = CreateLocalGitIntegrationRequest,
                res = [(200, CreateLocalGitIntegrationResponse, "Local git integration created"), err(400, "Invalid repository path"), e403_local, err(409, "Repository already connected")];
            get browse_local_git_directories "/v1/integrations/local-git/directories" => "Browse local directories for local repository registration",
                params = [q("path", Option<String>, "Absolute directory path to browse. Defaults to the daemon user's home directory")],
                res = [(200, BrowseLocalGitDirectoriesResponse, "Directory listing"), err(400, "Invalid or inaccessible path"), e403_local];
            get list_local_git_integrations "/v1/integrations/local-git" => "List local git integrations",
                res = [(200, ListIntegrationsResponse, "Local git integration list"), e403_local];
            delete delete_local_git_integration "/v1/integrations/local-git/{id}" => "Delete local git integration",
                params = [integration_id],
                res = [(200, OkResponse, "Deleted"), e403_local, err(404, "Integration not found")];
        }
        tag "Projects" {
            post create_project "/v1/projects" => "Create project",
                body = CreateProjectRequest,
                res = [(201, CreateProjectResponse, "Project created"), e400];
            post create_sample_project "/v1/projects/sample" => "Create a sample Flutter app" | "Local Only instances: runs `flutter create` in the backend's data\nfolder, commits it to a new Git repository and adds it as an app named\n\"Sample app\", so a first build works before any code of your own.",
                res = [(201, CreateProjectResponse, "Sample app created"), err(403, "Owner or admin role and Local Only mode required"), err(409, "Flutter or Git could not create the sample")];
            get list_projects "/v1/projects" => "List projects",
                params = [q("limit", Option<i64>, "Page size (default 50)"), q("offset", Option<i64>, "Page offset (default 0)"), q("search", Option<String>, "Filter by name (case-insensitive partial match)"), q("integration_id", Option<String>, "Filter by linked integration"), q("sort", Option<String>, "Sort by activity (pinned apps, then newest build), created_at, updated_at, or name"), q("direction", Option<String>, "Sort direction: asc or desc")],
                res = [(200, ListProjectsResponse, "Project list"), e400];
            get get_project "/v1/projects/{project_id}" => "Get project detail",
                params = [project_id],
                res = [(200, ProjectDetailResponse, "Project detail"), e404];
            patch update_project "/v1/projects/{project_id}" => "Update project",
                params = [project_id],
                body = UpdateProjectRequest,
                res = [(200, CreateProjectResponse, "Project updated"), e404];
            delete delete_project "/v1/projects/{project_id}" => "Delete project",
                params = [project_id],
                res = [(200, OkResponse, "Project deleted"), e404, err(409, "Project has active builds")];
            get detect_project_app "/v1/projects/{project_id}/app-detection" => "Detect the app in the repository" | "Reads `pubspec.yaml`, the platform folders and Oore config files on\nthe project's default branch through its source provider, so the web\nUI can propose the app's first pipelines.",
                params = [project_id],
                res = [(200, ProjectAppDetection, "What Oore found in the repository"), err(403, "Read permission required"), err(404, "Project or project source not found"), err(502, "Source provider request failed")];
            put add_project_favorite "/v1/projects/{project_id}/favorite" => "Pin an app" | "Pins the app for the signed-in person: it sorts first in the app\nlist, and its store releases reach their notifications.",
                params = [project_id],
                res = [(204, "Pinned"), e404_project];
            delete remove_project_favorite "/v1/projects/{project_id}/favorite" => "Unpin an app",
                params = [project_id],
                res = [(204, "Unpinned")];
            get list_signing_identities "/v1/projects/{project_id}/signing-identities" => "List a project's signing identities" | "The project credential library. Key material is never returned.",
                params = [project_id],
                res = [(200, ListSigningIdentitiesResponse, "Signing identities")];
            post create_signing_identity "/v1/projects/{project_id}/signing-identities" => "Add a signing identity" | "An Android keystore, or an iOS distribution certificate with its\nprovisioning profiles. A v2 file names it under `signing`.",
                params = [project_id],
                body = CreateSigningIdentityRequest,
                res = [(201, SigningIdentityResponse, "Identity added"), err(400, "Invalid material"), err(409, "Name taken")];
            patch update_signing_identity "/v1/projects/{project_id}/signing-identities/{identity_id}" => "Rename a signing identity or replace its material",
                params = [project_id, p("identity_id", "Identity ID")],
                body = UpdateSigningIdentityRequest,
                res = [(200, SigningIdentityResponse, "Identity saved"), e404];
            delete delete_signing_identity "/v1/projects/{project_id}/signing-identities/{identity_id}" => "Delete a signing identity" | "Refused while a pipeline's workflow settings pick it.",
                params = [project_id, p("identity_id", "Identity ID")],
                res = [(200, OkResponse, "Deleted"), err(409, "In use")];
        }
        tag "Project Members" {
            get list_project_members "/v1/projects/{project_id}/members" => "List project members",
                params = [project_id],
                res = [(200, ListProjectMembersResponse, "Member list"), e404_project];
            get list_project_member_candidates "/v1/projects/{project_id}/members/candidates" => "List eligible project member candidates",
                params = [project_id],
                res = [(200, ListProjectMemberCandidatesResponse, "Eligible member candidates"), err(403, "Manage Members permission required"), e404_project];
            post add_project_member "/v1/projects/{project_id}/members" => "Add a member to a project",
                params = [project_id],
                body = AddProjectMemberRequest,
                res = [(201, AddProjectMemberResponse, "Member added"), err(400, "Invalid user or user already has implicit access"), e404_project, err(409, "User is already a member")];
            patch update_project_member "/v1/projects/{project_id}/members/{user_id}" => "Update a project member's role",
                params = [project_id, user_id],
                body = UpdateProjectMemberRequest,
                res = [(200, UpdateProjectMemberResponse, "Member role updated"), err(404, "Project or member not found")];
            delete remove_project_member "/v1/projects/{project_id}/members/{user_id}" => "Remove a member from a project",
                params = [project_id, user_id],
                res = [(200, RemoveProjectMemberResponse, "Member removed"), err(404, "Project or member not found")];
        }
        tag "Pipelines" {
            get discover_repository_workflows "/v1/projects/{project_id}/repository-workflows" => "Discover repository-owned workflows" | "Reads supported Oore workflow files from the linked repository without\nmodifying it. The response contains validated behavior but never raw YAML,\nenvironment values, or source credentials.",
                params = [project_id, q("ref", Option<String>, "Branch, tag, or commit; defaults to the project branch"), q("path", Option<String>, "Additional explicit repository-relative config path")],
                res = [(200, DiscoverRepositoryWorkflowsResponse, "Secret-free repository workflow previews"), err(400, "Invalid ref or config path"), err(403, "Manage Pipelines permission required"), err(404, "Project source not found"), err(502, "Source provider request failed")];
            get list_repository_config_files "/v1/projects/{project_id}/repository-config-files" => "List config files found in the repository" | "Config files on the project's default branch as Oore last read them,\nwith the pipelines that use each. Served from a cache that pushes\nrefresh; it never calls the source provider. The first request for a\nproject that was never read starts a read in the background.",
                params = [project_id],
                res = [(200, RepositoryConfigFilesResponse, "Cached repository config files"), err(403, "Read permission required"), e404_project];
            post refresh_repository_config_files "/v1/projects/{project_id}/repository-config-files/refresh" => "Read the repository's config files now" | "Reads the default branch through the source provider, rewrites the\ncache, and adds pipelines for new files when the project's\n`auto_add_pipelines` is on. A failed read is reported in `error`\nbeside the files from the read before it.",
                params = [project_id],
                res = [(200, RepositoryConfigFilesResponse, "Refreshed repository config files"), err(403, "Manage Pipelines permission required"), err(404, "Project or project source not found")];
            post create_pipeline "/v1/projects/{project_id}/pipelines" => "Create pipeline",
                params = [project_id],
                body = CreatePipelineRequest,
                res = [(201, CreatePipelineResponse, "Pipeline created"), e400];
            get list_pipelines "/v1/projects/{project_id}/pipelines" => "List pipelines",
                params = [project_id, q("search", Option<String>, "Case-insensitive pipeline name search"), q("sort", Option<String>, "Sort by created_at or name"), q("direction", Option<String>, "Sort direction: asc or desc"), paging],
                res = [(200, ListPipelinesResponse, "Pipeline list"), err(400, "Invalid sort or direction")];
            get list_all_pipelines "/v1/pipelines" => "List pipelines across apps" | "Pipelines of every app the caller can read, ordered by app name then\npipeline name, each with its app's name. Use `name` to find one\npipeline without knowing its app.",
                params = [q("name", Option<String>, "Exact pipeline name, ignoring case"), q("search", Option<String>, "Part of the pipeline name, ignoring case. At most 200 characters."), q("project_id", Option<String>, "Only this app's pipelines"), q("limit", Option<i64>, "Page size (default 50, at most 200)"), q("offset", Option<i64>, "Page offset")],
                res = [(200, ListAllPipelinesResponse, "Pipelines"), e400];
            get get_pipeline "/v1/pipelines/{pipeline_id}" => "Get pipeline detail",
                params = [pipeline_id],
                res = [(200, PipelineDetailResponse, "Pipeline detail"), e404];
            get list_pipeline_workflows "/v1/pipelines/{pipeline_id}/workflows" => "List a pipeline's workflows" | "Reads the pipeline's repository file at `ref` and lists the version 2\nworkflows a build can name, with the platforms, triggers and store\nuploads of each. A missing, invalid or unreachable file is reported in\n`state`, not as an error.",
                params = [pipeline_id, q("ref", Option<String>, "Branch, tag, or commit; defaults to the project default branch")],
                res = [(200, PipelineWorkflowsResponse, "Workflows in the pipeline file"), err(400, "Invalid ref"), e404_pipeline];
            get list_pipeline_workflow_settings "/v1/pipelines/{pipeline_id}/workflow-settings" => "List a pipeline's workflow settings" | "Per-workflow overrides of the pipeline's v2 file: signing identities,\npublishing on or off, and the approval gate.",
                params = [pipeline_id],
                res = [(200, ListPipelineWorkflowSettingsResponse, "Workflow settings"), e404_pipeline];
            put update_pipeline_workflow_settings "/v1/pipelines/{pipeline_id}/workflow-settings/{workflow}" => "Replace one workflow's settings" | "Omitted fields are cleared, so the workflow follows its file again.\nChanging `approval_required` needs the Approve builds permission.",
                params = [pipeline_id, p("workflow", "Workflow name in the pipeline's file")],
                body = UpdatePipelineWorkflowSettingsRequest,
                res = [(200, PipelineWorkflowSettings, "Saved settings"), err(400, "Unknown identity or wrong kind"), err(403, "Permission required")];
            patch update_pipeline "/v1/pipelines/{pipeline_id}" => "Update pipeline",
                params = [pipeline_id],
                body = UpdatePipelineRequest,
                res = [(200, CreatePipelineResponse, "Pipeline updated"), e400, e404];
            delete delete_pipeline "/v1/pipelines/{pipeline_id}" => "Delete pipeline",
                params = [pipeline_id],
                res = [(200, OkResponse, "Pipeline deleted"), e404, err(409, "Pipeline has active builds")];
            post validate_pipeline "/v1/pipelines/validate" => "Validate pipeline config" | "Validates a pipeline configuration without persisting it.",
                body = ValidatePipelineRequest,
                res = [(200, ValidatePipelineResponse, "Validation result")];
            post plan_pipeline "/v1/pipelines/plan" => "Plan pipeline config" | "Resolves the steps a build would run for a `.oore.yaml` or the\npipeline's form settings, with the same validation as\n`oore pipeline validate`. Environment values are never returned and\nsecret references stay as written.",
                body = PlanPipelineRequest,
                res = [(200, PlanPipelineResponse, "Plan or validation errors"), err(400, "Neither or both sources given, or the file is too large")];
            post export_pipeline_yaml "/v1/pipelines/export-yaml" => "Export pipeline settings as `.oore.yaml`" | "Writes the pipeline's form settings as a `version: 2` `.oore.yaml`,\nwith `on` from the trigger settings and `publish` from the Publish\nsettings where they map exactly. The file is planned before it is\nreturned and runs what the settings run. Secret values and store\ncredentials never appear in it; secret references stay as written.",
                body = ExportPipelineYamlRequest,
                res = [(200, ExportPipelineYamlResponse, "The file, or why the settings cannot be exported")];
            post import_pipeline_yaml "/v1/pipelines/import-yaml" => "Import `.oore.yaml` into pipeline settings" | "Reads a `version: 2` `.oore.yaml` back into the pipeline's form\nsettings: the inverse of the export. The file is validated as\n`oore pipeline validate` does. Settings are returned only when the\nform can hold the whole file; exported again, they plan the same as\nthe file. Everything else is listed in `unsupported`. Nothing is\nsaved, and secret references stay as written.",
                body = ImportPipelineYamlRequest,
                res = [(200, ImportPipelineYamlResponse, "The form settings, or why the file cannot become them"), err(400, "The file is too large")];
            get get_pipeline_app_store_publish "/v1/pipelines/{pipeline_id}/publish/app-store" => "Get App Store publish settings",
                params = [pipeline_id],
                res = [(200, PipelineAppStorePublishResponse, "App Store publish settings"), e404_pipeline];
            put update_pipeline_app_store_publish "/v1/pipelines/{pipeline_id}/publish/app-store" => "Update App Store publish settings" | "Publishing uploads the pipeline's App Store IPA to App Store Connect with\nthe API key from iOS signing, then sends it to TestFlight groups or an\nApp Store version. Enabling it requires iOS signing with the `app_store`\nexport method and an App Store Connect API key.",
                params = [pipeline_id],
                body = AppStorePublishConfig,
                res = [(200, PipelineAppStorePublishResponse, "App Store publish settings updated"), err(400, "Invalid settings"), e404_pipeline];
        }
        tag "Pipeline Publishing" {
            get get_pipeline_google_play_publish "/v1/pipelines/{pipeline_id}/publish/google-play" => "Get Google Play publish settings" | "Requires project read access. Also reports whether the referenced\nservice account secret exists in a visible scope.",
                params = [pipeline_id],
                res = [(200, PipelineGooglePlayPublishResponse, "Google Play publish settings"), e404_pipeline];
            get get_pipeline_publish_readiness "/v1/pipelines/{pipeline_id}/publish/readiness" => "Check store readiness" | "What would stop the pipeline's next store submission: what App Store Connect shows now (unanswered age rating questions, missing App Review contact details, another open submission) and the refusals Apple or Google gave the last time, remembered until a submission goes through. Also the pre-flight level the next build uses. Requires project read access.",
                params = [pipeline_id],
                res = [(200, StoreReadinessResponse, "Store readiness"), e404_pipeline];
            put update_pipeline_google_play_publish "/v1/pipelines/{pipeline_id}/publish/google-play" => "Update Google Play publish settings" | "Requires the manage pipelines project permission. The service account\nJSON is stored separately as a secret and referenced by name.",
                params = [pipeline_id],
                body = GooglePlayPublishConfig,
                res = [(200, PipelineGooglePlayPublishResponse, "Saved settings"), err(400, "Invalid settings"), e403, e404_pipeline];
            post test_pipeline_google_play_credentials "/v1/pipelines/{pipeline_id}/publish/google-play/test-credentials" => "Test Google Play credentials" | "Requires the manage pipelines project permission. Exchanges the named\nservice account key for a token, then opens and discards a Play edit\nfor the app, so nothing changes in Play Console. A rejected key or\nmissing Play Console access is reported with `ok: false`.",
                params = [pipeline_id],
                body = GooglePlayCredentialsTestRequest,
                res = [(200, GooglePlayCredentialsTestResponse, "Check result"), e400_req, e403, e404_pipeline];
            get get_job_publish_plan "/v1/runners/{runner_id}/jobs/{job_id}/publish" => "Get job publish plan" | "Returns enabled store publish settings and the build changelog to the\nassigned runner while the job is active.",
                params = [runner_id, job_id, signing_token],
                res = [(200, RunnerPublishPlan, "Publish plan"), runner_auth, e409_job];
            post report_job_publish_result "/v1/runners/{runner_id}/jobs/{job_id}/publish-results" => "Report a store upload" | "Records a completed store upload for an active job.",
                params = [runner_id, job_id, signing_token],
                body = RunnerPublishResult,
                res = [(200, OkResponse, "Recorded"), runner_auth, e409_job];
            post report_job_rehearsal "/v1/runners/{runner_id}/jobs/{job_id}/rehearsal" => "Report a release rehearsal" | "Records what a rehearsal build's checks found for one store, and returns them with Oore's own store readiness findings added.",
                params = [runner_id, job_id, signing_token],
                body = RunnerRehearsalReport,
                res = [(200, RunnerRehearsalReportResponse, "Recorded"), runner_auth, err(409, "Job is not active or is not a rehearsal")];
            post check_job_app_store_preflight "/v1/runners/{runner_id}/jobs/{job_id}/app-store-preflight" => "Read App Store Connect before an upload" | "What App Store Connect already has for the signed IPA's app and version: whether the app exists, the highest build number uploaded for the version, the version's state and the live version. The runner turns them into pre-flight findings before it uploads. Uses the pipeline's App Store Connect API key.",
                params = [runner_id, job_id, signing_token],
                body = RunnerAppStorePreflightRequest,
                res = [(200, RunnerAppStorePreflightResponse, "What App Store Connect has"), runner_auth, e409_job];
        }
        tag "App Stores" {
            get get_project_stores "/v1/projects/{project_id}/stores" => "Get the app's store connections" | "The Google Play and App Store Connect connections the app's pipelines upload with, and the pipelines that keep their own credentials instead. Requires project read access.",
                params = [app_id],
                res = [(200, ProjectStoresResponse, "Store connections"), e404_app];
            put update_project_google_play_connection "/v1/projects/{project_id}/stores/google-play" => "Connect Google Play" | "Sets the service account secret and package the app's pipelines upload with. Requires the manage pipelines project permission.",
                params = [app_id],
                body = UpdateProjectGooglePlayConnectionRequest,
                res = [(200, ProjectStoresResponse, "Store connections"), err(400, "Invalid secret name or package"), e403, e404_app];
            delete delete_project_google_play_connection "/v1/projects/{project_id}/stores/google-play" => "Disconnect Google Play" | "Refused while a pipeline of the app uploads to Google Play with the app's connection. Requires the manage pipelines project permission.",
                params = [app_id],
                res = [(200, ProjectStoresResponse, "Store connections"), e403, e404_app, err(409, "Pipelines upload with this connection")];
            post test_project_google_play_connection "/v1/projects/{project_id}/stores/google-play/test" => "Test a Google Play connection" | "Checks the named service account key against Google Play, as the pipeline check does, without saving the settings. Requires the manage pipelines project permission.",
                params = [app_id],
                body = UpdateProjectGooglePlayConnectionRequest,
                res = [(200, GooglePlayCredentialsTestResponse, "Check result"), e400_req, e403, e404_app];
            put update_project_app_store_connection "/v1/projects/{project_id}/stores/app-store" => "Connect App Store Connect" | "Sets the stored App Store Connect key and bundle ID the app's pipelines upload with. Requires the manage pipelines project permission.",
                params = [app_id],
                body = UpdateProjectAppStoreConnectionRequest,
                res = [(200, ProjectStoresResponse, "Store connections"), err(400, "Unknown key or invalid bundle ID"), e403, e404_app];
            delete delete_project_app_store_connection "/v1/projects/{project_id}/stores/app-store" => "Disconnect App Store Connect" | "Pipelines fall back to the key in their iOS signing settings. Requires the manage pipelines project permission.",
                params = [app_id],
                res = [(200, ProjectStoresResponse, "Store connections"), e403, e404_app];
            post test_project_app_store_connection "/v1/projects/{project_id}/stores/app-store/test" => "Test an App Store Connect connection" | "Signs a token with the key and looks the bundle ID up in App Store Connect, without saving the settings. A rejected key or a missing app is reported with `ok: false`. Requires the manage pipelines project permission.",
                params = [app_id],
                body = UpdateProjectAppStoreConnectionRequest,
                res = [(200, AppStoreConnectionTestResponse, "Check result"), e400_req, e403, e404_app];
        }
        tag "Store Credentials" {
            get list_app_store_connect_keys "/v1/app-store-connect-keys" => "List shared App Store Connect keys" | "Returns key names, IDs and how many pipelines use each. Private keys are never returned. Requires pipeline read access.",
                res = [(200, ListAppStoreConnectKeysResponse, "Shared keys"), e403];
            post create_app_store_connect_key "/v1/app-store-connect-keys" => "Create shared App Store Connect key" | "Stores the `.p8` private key encrypted. Requires instance settings write access.",
                body = CreateAppStoreConnectKeyRequest,
                res = [(201, AppStoreConnectKeyResponse, "Key created"), err(400, "Invalid name, ID or private key"), e403, err(409, "A key with this name already exists")];
            put update_app_store_connect_key "/v1/app-store-connect-keys/{id}" => "Update shared App Store Connect key" | "Renames or replaces the key. Pipelines using it pick up the change on their next build. Requires instance settings write access.",
                params = [p("id", "Shared key ID")],
                body = UpdateAppStoreConnectKeyRequest,
                res = [(200, AppStoreConnectKeyResponse, "Key updated"), err(400, "Invalid name, ID or private key"), e403, err(404, "Key not found"), err(409, "A key with this name already exists")];
            delete delete_app_store_connect_key "/v1/app-store-connect-keys/{id}" => "Delete shared App Store Connect key" | "Refused while any pipeline uses the key. Requires instance settings write access.",
                params = [p("id", "Shared key ID")],
                res = [(200, OkResponse, "Key deleted"), e403, err(404, "Key not found"), err(409, "Pipelines still use this key")];
        }
        tag "Secrets" {
            get get_job_secrets "/v1/runners/{runner_id}/jobs/{job_id}/secrets" => "Get job-scoped secrets" | "Returns resolved instance, project and pipeline secrets (narrowest scope\nwins) only to the assigned runner while the job is active. Both the runner\nbearer token and job-scoped signing grant are required.",
                params = [runner_id, job_id, signing_token],
                res = [(200, RunnerJobSecretsResponse, "Resolved secrets"), runner_auth, e404_build, e409_job, err(500, "Secrets could not be loaded")];
        }
        tag "Pipeline Signing" {
            get get_pipeline_android_signing "/v1/pipelines/{pipeline_id}/android-signing" => "Get Android signing config",
                params = [pipeline_id],
                res = [(200, PipelineAndroidSigningResponse, "Android signing profiles")];
            put update_pipeline_android_signing "/v1/pipelines/{pipeline_id}/android-signing" => "Update Android signing config" | "Upload keystores and configure debug/release signing profiles.",
                params = [pipeline_id],
                body = UpdatePipelineAndroidSigningRequest,
                res = [(200, PipelineAndroidSigningResponse, "Signing config updated")];
            get get_pipeline_ios_signing "/v1/pipelines/{pipeline_id}/ios-signing" => "Get iOS signing config",
                params = [pipeline_id],
                res = [(200, PipelineIosSigningResponse, "iOS signing configuration")];
            put update_pipeline_ios_signing "/v1/pipelines/{pipeline_id}/ios-signing" => "Update iOS signing config" | "Upload certificates, provisioning profiles, and API credentials.\nRequest body limit: 10 MiB.",
                params = [pipeline_id],
                body = UpdatePipelineIosSigningRequest,
                res = [(200, PipelineIosSigningResponse, "Signing config updated")];
            post sync_pipeline_ios_signing "/v1/pipelines/{pipeline_id}/ios-signing/sync" => "Sync iOS provisioning profiles" | "Re-downloads provisioning profiles from Apple via App Store Connect API.",
                params = [pipeline_id],
                res = [(200, SyncPipelineIosSigningResponse, "Profiles synced")];
            get list_pipeline_ios_devices "/v1/pipelines/{pipeline_id}/ios-signing/devices" => "List registered iOS devices",
                params = [pipeline_id],
                res = [(200, ListPipelineIosDevicesResponse, "Device list")];
            post register_pipeline_ios_device "/v1/pipelines/{pipeline_id}/ios-signing/devices/register" => "Register iOS test device" | "Registers a device UDID and optionally triggers a provisioning profile sync.",
                params = [pipeline_id],
                body = RegisterIosDeviceRequest,
                res = [(200, RegisterIosDeviceResponse, "Device registered")];
            get get_job_android_signing "/v1/runners/{runner_id}/jobs/{job_id}/android-signing" => "Get job-scoped Android signing material" | "Returns Android signing profiles only to the assigned runner while the\njob is active. Both the runner bearer token and job-scoped signing grant\nare required.",
                params = [runner_id, job_id, signing_token],
                res = [(200, RunnerAndroidSigningResponse, "Android signing material"), runner_auth, e404_build, e409_job, err(500, "Signing material could not be loaded")];
            get get_job_ios_signing "/v1/runners/{runner_id}/jobs/{job_id}/ios-signing" => "Get job-scoped iOS signing material" | "Returns the iOS signing bundle only to the assigned runner while the job\nis active. Both the runner bearer token and job-scoped signing grant are\nrequired.",
                params = [runner_id, job_id, signing_token],
                res = [(200, RunnerIosSigningResponse, "iOS signing material"), runner_auth, e404_build, e409_job, err(500, "Signing material could not be loaded")];
        }
        tag "Builds" {
            post create_build "/v1/projects/{project_id}/builds" => "Create build" | "Queues a new build for the specified project.",
                params = [idempotency, project_id],
                body = CreateBuildRequest,
                res = [(201, CreateBuildResponse, "Build queued"), err(400, "Invalid input, or a workflow the pipeline file at the build commit does not define (`invalid_workflow`)"), err(404, "Project or pipeline not found"), err(409, "Project source is not configured or resolvable, or the Google Play service account secret is missing")];
            get preview_build_changelog "/v1/projects/{project_id}/builds/changelog-preview" => "Preview a Markdown changelog for a manual build.",
                params = [project_id, q("pipeline_id", String, "Pipeline ID"), q("branch", Option<String>, "Target branch"), q("commit_sha", Option<String>, "Target commit")],
                res = [(200, BuildChangelogPreviewResponse, "Generated changelog draft"), err(400, "Invalid revision"), err(404, "Project or pipeline not found")];
            get list_builds "/v1/builds" => "List builds" | "Returns builds, optionally filtered by project, pipeline, status, branch, trigger, actor, or creation time, or searched with `q`.",
                params = [q("limit", Option<i64>, "Page size (default 50)"), q("offset", Option<i64>, "Page offset (default 0)"), q("project_id", Option<String>, "Filter by project"), q("pipeline_id", Option<String>, "Filter by pipeline"), q("status", Option<String>, "Filter by one status or up to 9 comma-separated statuses"), q("branch", Option<String>, "Filter by exact branch name"), q("workflow", Option<String>, "Filter by exact .oore.yaml version 2 workflow name"), q("trigger", Option<String>, "Filter by one or more comma-separated trigger kinds: manual, api, schedule, push, pull_request, or tag_push. The last three are webhook events."), q("actor", Option<String>, "Filter by exact trigger actor (the user email for manual builds, the SCM login for webhook builds). At most 320 characters."), q("commit_sha", Option<String>, "Filter by commit: the full SHA or a prefix of at least 7 hex characters, ignoring case"), q("mine", Option<bool>, "Only builds you started or builds of apps you pinned."), q("created_after", Option<i64>, "Only builds created at or after this Unix time in seconds"), q("created_before", Option<i64>, "Only builds created before this Unix time in seconds. Must be later than created_after."), q("q", Option<String>, "Search builds, case-insensitively, by build number (with or without #), part of the branch, the start of the commit SHA, or part of the pipeline or project name. At most 200 characters."), q("sort", Option<String>, "Sort by created_at, status, project_name, pipeline_name, or branch"), q("direction", Option<String>, "Sort direction: asc or desc")],
                res = [(200, ListBuildsResponse, "Build list"), e400];
            get list_build_actors "/v1/builds/actors" => "List build actors" | "Distinct trigger actors on builds the caller can see, most recently active first, for the builds list's actor filter.",
                params = [q("project_id", Option<String>, "Only actors of this project's builds"), q("q", Option<String>, "Case-insensitive part of the actor. At most 200 characters."), q("limit", Option<i64>, "Maximum actors (default 50, at most 200)")],
                res = [(200, ListBuildActorsResponse, "Build actors"), e400];
            get get_build_insights "/v1/builds/insights" => "Get build insights" | "Success rate, run time, queue wait, a daily trend, per-project health\nand the most-failing pipelines for builds the caller can see.",
                params = [q("days", Option<i64>, "Window length in days: 7 (default), 14, 30 or 90"), q("project_id", Option<String>, "Limit to one project"), q("utc_offset_minutes", Option<i64>, "Caller's UTC offset for daily buckets, -720 to 840 (default 0)")],
                res = [(200, BuildInsightsResponse, "Build insights"), e400];
            get get_build_trends "/v1/builds/trends" => "Get build trends" | "Tests that failed and then passed on the same commit, and build steps whose median run time grew, across apps the caller can read.",
                params = [q("days", Option<i64>, "Window length in days: 7, 14, 30 (default) or 90")],
                res = [(200, BuildTrendsResponse, "Build trends"), e400];
            get get_build_failure_hint "/v1/builds/{build_id}/failure-hint" => "Get a failed build's likely cause" | "The log line that explains a failed build, with the likely cause and fix. No hint for a build that did not fail or whose log has no line that stands out.",
                params = [build_id],
                res = [(200, BuildFailureHintResponse, "Failure hint"), e404_build];
            get get_build_diagnosis "/v1/builds/{build_id}/diagnosis" => "Diagnose a build" | "Why a build failed, in one call: the failed step with its label and\nexit code, the log line that explains it with the likely cause and\nfix, the last lines of that step's log and the failed tests. A build\nthat did not fail answers with `failed_step` null and empty lists.",
                params = [build_id, q("tail", Option<i64>, "Log lines to return, 1 to 200 (default 40)")],
                res = [(200, BuildDiagnosis, "Diagnosis"), e400, e404];
            get get_build_explanation "/v1/builds/{build_id}/explanation" => "Get a build's AI explanation" | "The explanation a language model wrote, or is writing, for this\nfailed build. Poll while `status` is `pending`. Stored explanations\nstay readable after AI explanations are turned off.",
                params = [build_id],
                res = [(200, BuildExplanation, "Explanation"), err(404, "Build not found, or never explained (`explanation_not_found`)")];
            post explain_build "/v1/builds/{build_id}/explanation" => "Explain a failed build with AI" | "Asks the language model in AI settings why the build failed. Sends the\napp, pipeline, branch and commit title, the failed step and its log\n(secrets are masked when logs are stored), and failed tests. Answers\n200 with the stored explanation when there is one (unless `refresh`),\nor 202 with a `pending` one; poll `GET` until it is `ready` or\n`failed`. Needs permission to run builds in the app.",
                params = [build_id],
                body = (Option<ExplainBuildRequest>, "Optional"),
                res = [(200, BuildExplanation, "Stored explanation"), (202, BuildExplanation, "Being written"), err(403, "Not allowed to run builds in this app"), e404_build, err(409, "AI explanations are off (`ai_not_enabled`), or the build did not fail or has nothing to explain"), err(429, "The instance's daily limit of model calls is reached (`ai_limit_reached`)")];
            get get_build_rehearsal "/v1/builds/{build_id}/rehearsal" => "Get a release rehearsal's findings" | "What a rehearsal build checked for each store, blocking findings first. A rehearsal (`rehearsal: true` on `POST /v1/projects/{project_id}/builds`) signs and checks every store submission and submits nothing. Empty for a build that is not a rehearsal or has not reached its store checks.",
                params = [build_id],
                res = [(200, BuildRehearsalResponse, "Rehearsal findings"), e404_build];
            get get_build "/v1/builds/{build_id}" => "Get build detail",
                params = [build_id, q("wait", Option<i64>, "Hold the request up to this many seconds (1 to 60) until the build changes. Answers at once when the build has finished or changed after `since_updated_at`."), q("since_updated_at", Option<i64>, "With `wait`: the build's `updated_at` you last saw, in Unix seconds. Defaults to its current value.")],
                res = [(200, BuildDetailResponse, "Build detail"), e400, e404, err(429, "Too many requests are waiting for builds")];
            put keep_build "/v1/builds/{build_id}/keep" => "Keep a build's files" | "Retention cleanup skips a kept build until it is unkept.",
                params = [build_id],
                res = [(204, "Kept"), e404];
            delete unkeep_build "/v1/builds/{build_id}/keep" => "Stop keeping a build's files",
                params = [build_id],
                res = [(204, "No longer kept"), e404];
            post cancel_build "/v1/builds/{build_id}/cancel" => "Cancel build" | "Cancels a queued or running build.",
                params = [build_id],
                res = [(200, CancelBuildResponse, "Build cancelled"), e404, err(409, "Build not in cancellable state")];
            post approve_build "/v1/builds/{build_id}/approve" => "Approve build" | "Releases a build that is waiting for approval to the runner queue.\nRequires the project maintainer role.",
                params = [build_id],
                body = (BuildApprovalRequest, "Optional note for the audit log"),
                res = [(200, BuildApprovalResponse, "Build approved and queued"), err(403, "Not a project maintainer"), e404, err(409, "Build is not waiting for approval")];
            post reject_build "/v1/builds/{build_id}/reject" => "Reject build" | "Cancels a build that is waiting for approval. Requires the project\nmaintainer role.",
                params = [build_id],
                body = (BuildApprovalRequest, "Optional reason, shown on the build"),
                res = [(200, BuildApprovalResponse, "Build rejected and canceled"), err(403, "Not a project maintainer"), e404, err(409, "Build is not waiting for approval")];
            post rerun_build "/v1/builds/{build_id}/rerun" => "Re-run build" | "Creates a new build cloning the original build's config_snapshot, branch, and commit_sha.",
                params = [idempotency, p("build_id", "Source build ID to re-run")],
                res = [(201, RerunBuildResponse, "Re-run build queued"), err(404, "Source build not found"), err(409, "Source build is not in a terminal state")];
            post retry_build_step "/v1/builds/{build_id}/retry-step" => "Retry a build step" | "Queues a new build that runs one store upload of a finished build again,\nplus any later upload that has not succeeded, with the artifacts the\nbuild already stored. Only steps listed in the build's\n`retryable_steps` can be retried; other steps need a full re-run.",
                params = [p("build_id", "Build whose step to retry")],
                body = RetryBuildStepRequest,
                res = [(201, RerunBuildResponse, "Retry build queued"), err(400, "The step can never be retried on its own"), e403, e404_build, err(409, "The build is still running, or this step cannot be retried for it")];
            get list_build_feedback "/v1/builds/{build_id}/feedback" => "List build feedback" | "Notes testers sent about this build, oldest first. Needs read access\nto the build's project.",
                params = [build_id],
                res = [(200, ListBuildFeedbackResponse, "Feedback for the build"), e404_build];
            post create_build_feedback "/v1/builds/{build_id}/feedback" => "Send build feedback" | "Files a tester's note against a build, with optional device, OS\nversion, app version and a PNG, JPEG or WebP screenshot of up to\n5 MiB. Anyone who can install the build's artifacts can send one. The\nnote shows on the build's timeline and is sent to the project's\nnotification channels as a `qa_feedback` event. Each person can send\n10 notes per 10 minutes.",
                params = [build_id],
                body = CreateBuildFeedbackRequest,
                res = [(201, BuildFeedback, "Feedback recorded"), err(400, "Missing message, a field too long, or an artifact from another build"), e403, e404_build, err(409, "A screenshot was attached but artifact storage is not configured"), err(413, "Screenshot larger than 5 MiB"), err(415, "Screenshot is not a PNG, JPEG or WebP image"), err(429, "Too much feedback sent recently")];
            get get_build_feedback_screenshot "/v1/builds/{build_id}/feedback/{feedback_id}/screenshot" => "Get a build feedback screenshot" | "Returns the screenshot attached to a feedback note, with the image\ntype detected from its bytes. Needs read access to the build's project.",
                params = [build_id, p("feedback_id", "Feedback ID")],
                res = [(200, BinaryPayload, "Screenshot image", "image/*"), err(404, "Build, feedback or screenshot not found"), err(500, "The screenshot could not be read from artifact storage")];
            post report_job_test_results "/v1/runners/{runner_id}/jobs/{job_id}/test-results" => "Report test results" | "Runner reports the tests parsed from one build step. Reports from\nseveral steps of a build add up. Only accepted while the build runs.",
                params = [runner_id, job_id],
                body = RunnerTestReport,
                res = [(200, OkResponse, "Recorded"), err(403, "Runner does not match the assignment"), e404_build, err(409, "Build is not running")];
            get get_build_test_results "/v1/builds/{build_id}/tests" => "Get build test results" | "Returns the test summary and failed tests of a build. Each failure\ncarries its outcome in recent test-reporting builds of the same\npipeline and whether it looks flaky.",
                params = [build_id],
                res = [(200, BuildTestResultsResponse, "Test results"), e404_build];
            post report_job_analysis "/v1/runners/{runner_id}/jobs/{job_id}/analysis" => "Report the analyzer summary" | "Runner reports the `dart analyze --format=json` summary of a build. A\nlater report replaces an earlier one. Only accepted while the build\nruns.",
                params = [runner_id, job_id],
                body = RunnerAnalyzerReport,
                res = [(200, OkResponse, "Recorded"), err(403, "Runner does not match the assignment"), e404_build, err(409, "Build is not running")];
            get get_build_analysis "/v1/builds/{build_id}/analysis" => "Get the build's analyzer summary" | "Returns the `dart analyze` counts and most severe diagnostics of a\nbuild, with the baseline build on the base branch it compares with.\n`analysis` is `null` when the build reported none.",
                params = [build_id],
                res = [(200, BuildAnalysisResponse, "Analyzer summary"), e404_build];
        }
        tag "Releases" {
            get get_store_vitals "/v1/store-vitals" => "Get store vitals" | "Google Play crash and ANR rates with top issues, and App Store hang\nrate and launch time, for every app the caller's projects released to a\nstore. The daemon reads the stores every few hours with the projects'\npublishing credentials and serves its latest copy.",
                res = [(200, StoreVitalsResponse, "Store vitals")];
            post refresh_store_vitals "/v1/store-vitals/refresh" => "Refresh store vitals" | "Asks the daemon to read the stores now for the caller's apps, for\nexample right after granting a missing permission. Waits up to 20\nseconds for the reads and returns what has been read by then. Apps read\nin the last 30 seconds are not read again.",
                res = [(200, StoreVitalsResponse, "Store vitals after the refresh")];
            get list_releases "/v1/releases" => "List releases" | "Releases in projects the caller can read, newest first.",
                params = [q("project_id", Option<String>, "Filter by project"), q("build_id", Option<String>, "Filter by build"), q("state", Option<String>, "Filter by one state or comma-separated states"), q("origin", Option<String>, "Filter by origin: oore or adopted"), q("limit", Option<i64>, "Page size, 1 to 200 (default 50)"), q("offset", Option<i64>, "Page offset (default 0)")],
                res = [(200, ListReleasesResponse, "Release list"), e400];
            post create_release "/v1/releases" => "Create release" | "Records a release for a succeeded build. Requires the project maintainer role.",
                params = [idempotency],
                body = CreateReleaseRequest,
                res = [(200, Release, "Created release"), e400, e403, e404_build, err(409, "Build has not succeeded")];
            get get_release "/v1/releases/{release_id}" => "Get release" | "Release detail with its full state history, oldest first.",
                params = [p("release_id", "Release ID")],
                res = [(200, ReleaseDetailResponse, "Release detail"), e404];
            post sync_store_releases "/v1/releases/store-sync" => "Sync store releases" | "Reads Google Play tracks and App Store Connect versions for the apps Oore's pipelines publish, and follows the releases made outside Oore as `adopted` releases. Runs every 15 minutes on its own. Requires maintainer of each project synced.",
                body = (StoreSyncRequest, "Optional project"),
                res = [(200, StoreSyncResponse, "What the sync read and adopted"), e403];
            get list_release_events "/v1/release-events" => "List release events" | "Recent release history entries across projects the caller can read, newest first.",
                params = [q("project_id", Option<String>, "Filter by project"), q("limit", Option<i64>, "Page size, 1 to 200 (default 50)")],
                res = [(200, ListReleaseActivityResponse, "Release activity"), e400];
            get get_release_notes "/v1/projects/{project_id}/release-notes/{version_name}" => "Get a version's release notes" | "The release notes of one app version, such as 2.5.1. Every build of the version shows them, and its store uploads and promotions send them: TestFlight \"What to Test\", App Store \"What's New\" and Google Play.",
                params = [project_id, version_name],
                res = [(200, VersionReleaseNotes, "Release notes"), err(404, "The version has no notes yet")];
            put update_release_notes "/v1/projects/{project_id}/release-notes/{version_name}" => "Write a version's release notes" | "Replaces the notes and stops Oore drafting them from commits. Notes read from the repository are refused with 409 `notes_in_repository`: change the file instead.",
                params = [project_id, version_name],
                body = UpdateVersionReleaseNotesRequest,
                res = [(200, VersionReleaseNotes, "Release notes"), e400, err(404, "No build of the app is this version"), err(409, "The notes come from the repository")];
            get draft_release_notes "/v1/projects/{project_id}/release-notes/{version_name}/draft" => "Draft a version's release notes from commits" | "Commit titles, without authors, since the last version that reached a store, up to the version's newest build. Nothing is saved.",
                params = [project_id, version_name],
                res = [(200, ReleaseNotesDraftResponse, "Drafted notes"), err(404, "No build of the app is this version")];
            get list_release_freezes "/v1/release-freezes" => "List release freezes" | "The instance-wide freeze and the freezes of apps the caller can read. While a freeze holds an app, store uploads are skipped, promotions and rollout changes that reach more users are refused, and scheduled rollout steps wait.",
                res = [(200, ListReleaseFreezesResponse, "Release freezes")];
            put set_release_freeze "/v1/release-freezes" => "Freeze releases" | "Freeze one app (maintainer) or every app (instance owner or admin, no project_id). Freezing again replaces the reason.",
                body = SetReleaseFreezeRequest,
                res = [(200, ReleaseFreeze, "The freeze"), e400, e403_forb];
            delete delete_release_freeze "/v1/release-freezes/{freeze_id}" => "Lift a release freeze",
                params = [p("freeze_id", "Freeze ID")],
                res = [(204, "Lifted"), e403_forb, err(404, "Freeze not found")];
        }
        tag "Environments" {
            get list_project_environments "/v1/projects/{project_id}/environments" => "List project environments" | "Environments in promotion order, each with its newest release, plus pending promotions and the most recent decided ones.",
                params = [project_id],
                res = [(200, ListProjectEnvironmentsResponse, "Environments and promotions"), e404_project];
            post create_project_environment "/v1/projects/{project_id}/environments" => "Create environment" | "Adds an environment at the end of the promotion path. Requires the project maintainer role. A release recorded on the environment's store and track belongs to it.",
                params = [project_id],
                body = CreateProjectEnvironmentRequest,
                res = [(200, ProjectEnvironment, "Created environment"), e400, e403, e404_project, err(409, "Key, or store and track, already used")];
            patch update_project_environment "/v1/projects/{project_id}/environments/{environment_id}" => "Update environment" | "Changes the name, track, approval rule, rollout policy or position. Requires the project maintainer role.",
                params = [project_id, environment_id],
                body = UpdateProjectEnvironmentRequest,
                res = [(200, ProjectEnvironment, "Updated environment"), e400, e403, e404, err(409, "Store and track already used")];
            delete delete_project_environment "/v1/projects/{project_id}/environments/{environment_id}" => "Delete environment" | "Its releases stay without an environment; its promotions are removed. Requires the project maintainer role.",
                params = [project_id, environment_id],
                res = [(200, OkResponse, "Deleted"), e403, e404, err(409, "A promotion is in progress")];
            get get_promotion_readiness "/v1/projects/{project_id}/environments/{environment_id}/readiness" => "Check a promotion's store readiness" | "What would stop promoting the build into the environment, blocking findings first. Only a promotion of a TestFlight build to the App Store has checks: the store readiness check an App Store upload runs (age rating questions, App Review contact details when the environment submits for review, another open submission, refusals remembered from the last submission) and whether App Store Connect has an editable App Store version for the build's version. Other environments answer with no items. Requires project read access.",
                params = [project_id, environment_id, q("build_id", String, "The build to promote")],
                res = [(200, StoreReadinessResponse, "Store readiness for the promotion"), e403, err(404, "Project, environment or build not found")];
            post promote_build "/v1/projects/{project_id}/promotions" => "Promote build" | "Puts the version a build's live Google Play release already uploaded on the environment's track and records a release with the environment's rollout policy. Nothing is rebuilt. Promoting straight in requires the maintainer role; when the environment requires approval, a developer may ask and the promotion waits as `pending` without touching the store. Writes an audit log entry.",
                params = [idempotency, project_id],
                body = CreatePromotionRequest,
                res = [(200, EnvironmentPromotion, "The promotion, completed or pending"), e403, err(404, "Project, environment or build not found"), err(409, "Already in the environment, pending, unsupported store, or no live release to promote"), err(502, "The store rejected the promotion")];
            post approve_promotion "/v1/projects/{project_id}/promotions/{promotion_id}/approve" => "Approve promotion" | "Approves a pending promotion and makes the store change as the approver. Requires one of the environment's approvers (by default any maintainer). API tokens cannot decide promotions. Writes an audit log entry.",
                params = [project_id, p("promotion_id", "Promotion ID")],
                body = (Option<PromotionDecisionRequest>, "Optional reason"),
                res = [(200, EnvironmentPromotion, "Completed promotion"), err(403, "Not one of the environment's approvers, or an API token"), e404, err(409, "Not pending, or the build changed while it waited"), err(502, "The store rejected the promotion")];
            post reject_promotion "/v1/projects/{project_id}/promotions/{promotion_id}/reject" => "Reject promotion" | "Rejects a pending promotion; nothing changes at the store. Requires one of the environment's approvers (by default any maintainer). API tokens cannot decide promotions. Writes an audit log entry.",
                params = [project_id, p("promotion_id", "Promotion ID")],
                body = (Option<PromotionDecisionRequest>, "Optional reason"),
                res = [(200, EnvironmentPromotion, "Rejected promotion"), err(403, "Not one of the environment's approvers, or an API token"), e404, err(409, "Not pending")];
        }
        tag "Runners" {
            post register_runner "/v1/runners/register" => "Register runner" | "Registers a new build runner and returns a runner authentication token.",
                body = RegisterRunnerRequest,
                res = [(200, RegisterRunnerResponse, "Runner registered")];
            get list_runners "/v1/runners" => "List runners",
                params = [q("q", Option<String>, "Search runners"), sort_dir, paging],
                res = [(200, ListRunnersResponse, "Runner list")];
            get get_runner "/v1/runners/{runner_id}" => "Get runner" | "Retrieves a single runner by ID, including its current status and health information.",
                params = [runner_id],
                res = [(200, UpdateRunnerResponse, "Runner details"), err(404, "Runner not found")];
            patch update_runner "/v1/runners/{runner_id}" => "Update runner",
                params = [runner_id],
                body = UpdateRunnerRequest,
                res = [(200, UpdateRunnerResponse, "Runner updated")];
            delete delete_runner "/v1/runners/{runner_id}" => "Delete runner" | "Deletes a user-registered runner that has never claimed a build.",
                params = [runner_id],
                res = [(204, "Runner deleted"), e403_perm, err(404, "Runner not found"), err(409, "Managed runner or runner with builds")];
            post purge_runner_caches "/v1/runners/{runner_id}/caches/purge" => "Purge runner caches" | "Asks a runner to delete its dependency caches (pub, Gradle, CocoaPods and\nXcode DerivedData). The runner purges before its next build and clears\n`cache_purge_requested_at` through its heartbeat.",
                params = [runner_id],
                res = [(200, UpdateRunnerResponse, "Purge requested"), e403_perm, err(404, "Runner not found")];
            post runner_heartbeat "/v1/runners/{runner_id}/heartbeat" => "Runner heartbeat" | "Sends a heartbeat from a runner to report its status. Authenticated via runner token.\n`capabilities.caches` carries dependency cache sizes; the response carries a pending\ncache purge request.",
                params = [runner_id],
                body = RunnerHeartbeatRequest,
                res = [(200, RunnerHeartbeatResponse, "Heartbeat recorded")];
            post claim_job "/v1/runners/{runner_id}/claim" => "Claim job" | "Runner claims the next queued build. Returns `null` job if no builds are available.",
                params = [runner_id],
                body = ClaimJobRequest,
                res = [(200, ClaimJobResponse, "Job claimed (or null)")];
            get gitlab_checkout_discovery "/v1/runners/{runner_id}/jobs/{job_id}/gitlab/{git_path}" => "Discover a private GitLab repository for checkout" | "Internal Git smart-HTTP endpoint. The runner token is accepted only for\nthe repository assigned to this job; GitLab credentials remain server-side.",
                params = [runner_id, job_id, p("git_path", "Multi-segment assigned repository info/refs path; preserve slash separators"), q("service", String, "Must be git-upload-pack")],
                res = [(200, BinaryPayload, "Git upload-pack discovery response", "application/x-git-upload-pack-advertisement"), err(403, "Repository path does not match the assigned job")];
            post gitlab_checkout_upload_pack "/v1/runners/{runner_id}/jobs/{job_id}/gitlab/{git_path}" => "Stream a private GitLab upload-pack request",
                params = [runner_id, job_id, p("git_path", "Multi-segment assigned repository git-upload-pack path; preserve slash separators")],
                body = (BinaryPayload, "Git upload-pack request", "application/x-git-upload-pack-request"),
                res = [(200, BinaryPayload, "Git upload-pack response", "application/x-git-upload-pack-result"), err(403, "Repository path does not match the assigned job")];
            post update_job_status "/v1/runners/{runner_id}/jobs/{job_id}/status" => "Update job status" | "Runner reports build status transitions and step results.",
                params = [runner_id, job_id],
                body = UpdateJobStatusRequest,
                res = [(200, BuildDetailResponse, "Status updated"), err(409, "Invalid state transition")];
            post report_build_identity "/v1/runners/{runner_id}/jobs/{job_id}/identity" => "Report build identity" | "Runner reports the commit title and author and the app version once\nit has checked out the build's source.",
                params = [runner_id, job_id],
                body = ReportBuildIdentityRequest,
                res = [(204, "Identity stored"), err(403, "The build is not assigned to this runner")];
            get get_job_status "/v1/runners/{runner_id}/jobs/{job_id}" => "Get job status" | "Runner checks the current status of its assigned build.",
                params = [runner_id, job_id],
                res = [(200, JobStatusResponse, "Job status")];
            get get_job_retry_artifacts "/v1/runners/{runner_id}/jobs/{job_id}/retry-artifacts" => "Get artifacts for a step retry" | "Returns the source build's stored artifacts that a retry job uploads,\nwith short-lived download URLs, while the job is active.",
                params = [runner_id, job_id, signing_token],
                res = [(200, RunnerRetryArtifactsResponse, "Artifacts to reuse"), runner_auth, err(409, "Job is not active or is not a step retry")];
        }
        tag "Build Logs" {
            post append_build_logs "/v1/runners/{runner_id}/jobs/{job_id}/logs" => "Append build logs" | "Runner appends log chunks to a build. Max 10,000 lines per build, 4KB per line.",
                params = [runner_id, job_id],
                body = AppendBuildLogsRequest,
                res = [(200, AppendBuildLogsResponse, "Logs appended")];
            get get_build_logs "/v1/builds/{build_id}/logs" => "Get build logs" | "Returns paginated historical build logs.",
                params = [build_id, q("after_sequence", Option<i64>, "Return logs after this sequence"), q("limit", Option<i64>, "Page size (default 1000, at most 5000)"), q("step", Option<String>, "Only lines of this step, by its name in the build's `step_results`"), q("tail", Option<i64>, "Only the last this many matching lines (at most 5000)"), q("search", Option<String>, "Only lines containing this text, ignoring case. At most 200 characters."), q("context", Option<i64>, "With `search`, also this many lines before and after each match (0 to 50)")],
                res = [raw(status = 200, description = "Build logs. With `step`, `tail` or `search`, `total` counts the matching lines. With `Accept: text/plain`, the lines alone, one per line, and the count in `X-Oore-Log-Total`.",
                content(
                    (BuildLogsResponse = "application/json"),
                    (String = "text/plain"),
                ),), e400];
            get stream_build_logs "/v1/builds/{build_id}/logs/stream" => "Stream build logs (SSE)" | "Server-sent event stream of build logs. Requires a short-lived streaming\ntoken obtained from `POST /v1/builds/{build_id}/stream-token`.",
                auth = [("bearer_auth" = []), ()],
                params = [build_id, q("token", Option<String>, "Short-lived streaming token; omit when bearer authentication is used")],
                res = [(200, String, "SSE log stream", "text/event-stream"), e401_tok];
            post create_stream_token "/v1/builds/{build_id}/stream-token" => "Create stream token" | "Exchanges a session token for a short-lived (5 min) streaming token\nsuitable for use in SSE query parameters.",
                params = [build_id],
                res = [(200, StreamTokenResponse, "Streaming token created")];
        }
        tag "Events" {
            get stream_events "/v1/events" => "Stream live events (SSE)" | "Server-sent event stream of build, runner and release changes, so\nclients can refresh without polling. Every connection starts with a\n`ready` event (`EventStreamReady`). Then: `build` (`BuildChangedEvent`),\n`release` (`ReleaseChangedEvent`), `runner` (`RunnerChangedEvent`, only\nfor users who can read runners), `resync` (`EventStreamResync`, events\nwere dropped and clients should refetch) and `done` (the stream ends,\ndata is the reason). Build and release events are limited to projects\nthe caller can read. Build, release and runner events carry an\nincreasing SSE `id`. A client that reconnects with `Last-Event-ID` (or\n`since`) gets the events it missed first; when they are no longer kept,\nit gets a `resync` with reason `replay_unavailable` and should refetch.\nWithout either, refetch once on `ready`. Comment keepalives are sent\nevery 15 seconds.",
                params = [q("project_id", Option<String>, "Only send build and release events for this project"), q("since", Option<i64>, "Replay events after this event id, like `Last-Event-ID`"), h("Last-Event-ID", Option<String>, "The id of the last event received; events after it are replayed first")],
                res = [(200, String, "SSE event stream", "text/event-stream"), err(401, "Missing or invalid token"), err(403, "No read access to the project"), err(429, "Too many open event streams")];
        }
        tag "Artifacts" {
            post create_artifact "/v1/runners/{runner_id}/jobs/{job_id}/artifacts" => "Create artifact" | "Runner creates an artifact record and gets a signed upload URL.",
                params = [runner_id, job_id],
                body = CreateArtifactRequest,
                res = [(200, CreateArtifactResponse, "Artifact created with upload URL")];
            post complete_artifact "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/complete",
                params = [p("runner_id"), p("job_id"), p("artifact_id")],
                body = CompleteArtifactRequest,
                res = [(200, CompleteArtifactResponse)];
            post abort_artifact "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/abort",
                params = [p("runner_id"), p("job_id"), p("artifact_id")],
                body = CompleteArtifactRequest,
                res = [(200, CompleteArtifactResponse)];
            get list_artifacts "/v1/builds/{build_id}/artifacts" => "List build artifacts",
                params = [build_id],
                res = [(200, ListArtifactsResponse, "Artifact list")];
            get get_build_size_report "/v1/builds/{build_id}/sizes" => "Get build artifact sizes" | "Returns the size of each artifact the build published and its change\nfrom the latest earlier successful build of the same pipeline on the\nbase branch: a pull request's target branch, otherwise the project's\ndefault branch.",
                params = [build_id],
                res = [(200, BuildSizeReport, "Artifact sizes and changes"), e404_build];
            get list_project_artifacts "/v1/projects/{project_id}/artifacts" => "List available artifacts across a project",
                params = [project_id, q("limit", Option<i64>, "Maximum artifacts to return (defaults to 200, max 200)")],
                res = [(200, ListArtifactsResponse, "Project artifact list"), e400];
            post list_build_artifacts "/v1/artifacts/query" => "List available artifacts for a bounded set of builds",
                body = ListBuildArtifactsRequest,
                res = [(200, ListArtifactsResponse, "Artifact list"), err(400, "Too many build IDs")];
            post generate_download_link "/v1/artifacts/{artifact_id}/download-link" => "Generate download link" | "Returns a signed download URL for an artifact. URLs expire after 15 minutes.",
                params = [artifact_id],
                res = [(200, ArtifactDownloadLinkResponse, "Signed download URL"), e404_artifact];
            post create_artifact_install_link "/v1/artifacts/{artifact_id}/install-link" => "Create device install link" | "Creates a one-hour install session for an APK or install-ready signed IPA.\nQA viewers may use this endpoint through their artifact read permission.",
                params = [artifact_id],
                res = [(200, ArtifactInstallLinkResponse, "Device install session"), e404_artifact, e410_artifact, err(412, "External HTTPS access is not ready"), err(422, "Artifact is not install-ready")];
            put upload_local_artifact "/v1/artifacts/local-upload/{token}" => "Upload an artifact to local storage" | "Stores a bounded binary artifact using the signed path token. The token\nis the authorization; no session bearer token is used.",
                auth = public,
                params = [p("token", "Signed local upload token")],
                body = (BinaryPayload, "Raw artifact bytes", "application/octet-stream"),
                res = [(200, "Artifact stored"), err(401, "Upload token is invalid or expired"), err(413, "Artifact exceeds the configured upload limit"), err(500, "Artifact storage failed")];
            get download_local_artifact "/v1/artifacts/download/{token}" => "Download an artifact from local storage" | "Returns the artifact bytes using the signed path token.",
                auth = public,
                params = [download_token],
                res = [(200, BinaryPayload, "Artifact bytes", "application/octet-stream"), err(404, "Artifact not found or token expired"), err(500, "Artifact storage failed")];
            get download_local_artifact_legacy "/v1/artifacts/local-download/{token}" => "Download an artifact from the legacy local-storage route" | "Backward-compatible alias for signed local artifact downloads.",
                auth = public,
                params = [download_token],
                res = [(200, BinaryPayload, "Artifact bytes", "application/octet-stream"), err(404, "Artifact not found or token expired"), err(500, "Artifact storage failed")];
            get get_ios_install_manifest "/install/ios/{token}/manifest.plist" => "Get iOS OTA install manifest" | "Returns an Apple property-list manifest authorized by the scoped token in the URL.",
                auth = public,
                params = [p("token", "Artifact install token")],
                res = [(200, String, "Apple OTA installation manifest", "application/xml"), e401_tok, e404_artifact, e410_artifact, err(412, "External HTTPS access is not ready"), err(422, "IPA is not install-ready"), err(500, "Install manifest could not be generated")];
            get get_ios_install_manifest_v1 "/v1/artifacts/install/ios/{token}/manifest.plist" => "Get an iOS OTA install manifest from the versioned route" | "Returns an Apple property-list manifest authorized by the install token\nin the URL.",
                auth = public,
                params = [p("token", "Artifact install token")],
                res = [(200, String, "Apple OTA installation manifest", "application/xml"), e401_tok, e404_artifact, e410_artifact, err(412, "External HTTPS access is not ready"), err(422, "IPA is not install-ready"), err(500, "Install manifest could not be generated")];
            get download_local_artifact_install "/install/download/{token}" => "Download an artifact from the install delivery route" | "Returns local artifact bytes using the signed path token.",
                auth = public,
                params = [download_token],
                res = [(200, BinaryPayload, "Artifact bytes", "application/octet-stream"), err(404, "Artifact not found or token expired"), err(500, "Artifact storage failed")];
        }
        tag "Notification Channels" {
            get list_notification_channels "/v1/settings/notification-channels" => "List notification channels" | "Returns all configured notification channels.",
                params = [q("q", Option<String>, "Search notification channels"), sort_dir, paging],
                res = [(200, ListNotificationChannelsResponse, "List of notification channels"), e401, e403_forb];
            post create_notification_channel "/v1/settings/notification-channels" => "Create notification channel" | "Creates a new webhook or Mattermost notification channel.",
                body = CreateNotificationChannelRequest,
                res = [(200, NotificationChannelResponse, "Channel created"), e400, e401, e403_forb];
            get get_notification_channel "/v1/settings/notification-channels/{id}" => "Get notification channel" | "Returns details for a single notification channel.",
                params = [channel_id],
                res = [(200, NotificationChannelResponse, "Channel details"), e401, e404];
            put update_notification_channel "/v1/settings/notification-channels/{id}" => "Update notification channel" | "Updates an existing notification channel. Omitted fields are preserved.",
                params = [channel_id],
                body = UpdateNotificationChannelRequest,
                res = [(200, NotificationChannelResponse, "Channel updated"), e400, e401, e404];
            delete delete_notification_channel "/v1/settings/notification-channels/{id}" => "Delete notification channel" | "Permanently deletes a notification channel and its delivery history.",
                params = [channel_id],
                res = [(200, DeleteNotificationChannelResponse, "Channel deleted"), e401, e404];
            post test_notification_channel "/v1/settings/notification-channels/{id}/test" => "Test notification channel" | "Sends a test notification to verify the channel is configured correctly.",
                params = [channel_id],
                res = [(200, TestNotificationChannelResponse, "Test result"), e401, e404];
            get list_notification_deliveries "/v1/settings/notification-channels/{id}/deliveries" => "List notification deliveries" | "Returns delivery history for a notification channel (most recent 100).",
                params = [channel_id],
                res = [(200, ListNotificationDeliveriesResponse, "Delivery history"), e401, e404];
        }
        tag "Audit Logs" {
            get list_audit_logs "/v1/audit-logs" => "List audit log entries" | "Returns a paginated, filterable list of audit log entries recording\nuser and system actions. Owner and admin roles only.",
                params = [q("limit", Option<i64>, "Page size (default 50, max 200)"), q("offset", Option<i64>, "Page offset (default 0)"), q("actor_id", Option<String>, "Filter by actor user ID, or `system` for entries without an actor"), q("token_id", Option<String>, "Filter to entries made through this API token"), q("action", Option<String>, "Filter by exact action string"), q("q", Option<String>, "Search text matched against the action, the actor, the details, and the names of apps and pipelines"), q("category", Option<AuditLogCategory>, "Filter by kind of activity"), q("resource_type", Option<String>, "Filter by resource type"), q("from_ts", Option<i64>, "Start of time range (unix timestamp)"), q("to_ts", Option<i64>, "End of time range (unix timestamp)"), q("sort", Option<String>, "Sort by created_at, actor_email, action, or resource_type"), q("direction", Option<String>, "Sort direction: asc or desc")],
                res = [(200, ListAuditLogsResponse, "Paginated audit log entries"), e400, e403_perm];
            get get_audit_log_activity "/v1/audit-logs/activity" => "Summarize recent audit activity" | "Returns the number of audit log entries per calendar day over the\nmost recent days, with how many people were active and how many\nentries record something blocked or failed. Owner and admin roles only.",
                params = [q("days", Option<i64>, "Days to cover, ending today (default 14, max 90)"), q("utc_offset_minutes", Option<i64>, "The caller's offset from UTC in minutes, used to split days (default 0)")],
                res = [(200, AuditLogActivityResponse, "Audit activity per day"), e400, e403_perm];
        }
        tag "API Tokens" {
            get list_api_tokens "/v1/api-tokens" => "List API tokens" | "Returns all API tokens visible to the caller. Admins and owners see all\ntokens; other roles see only their own.",
                params = [q("q", Option<String>, "Search API tokens"), sort_dir, paging],
                res = [(200, ListApiTokensResponse, "List of API tokens"), e401, e403_forb];
            post create_api_token "/v1/api-tokens" => "Create API token" | "Creates a new API token. The plaintext token is returned only in this\nresponse and cannot be retrieved again.",
                body = CreateApiTokenRequest,
                res = [(200, CreateApiTokenResponse, "Token created"), e400_req, e401, err(403, "Forbidden or role escalation")];
            delete revoke_api_token "/v1/api-tokens/{token_id}" => "Revoke API token" | "Revokes an API token by ID. Non-admin users can only revoke their own\ntokens.",
                params = [p("token_id", "API token ID")],
                res = [(200, RevokeApiTokenResponse, "Token revoked"), e401, e403_forb, err(404, "Token not found")];
        }
        tag "Approval Requests" {
            get list_approval_requests "/v1/approval-requests" => "List approval requests" | "Waiting requests first, then the newest. An API token sees its own\nrequests; a person sees requests on their own tokens and on apps they\nare a member of, and the owner and admins see every request.",
                params = [q("status", Option<String>, "pending, running, approved, failed, denied, expired or all"), q("limit", Option<i64>, "Page size (1-100, default 50)"), q("offset", Option<i64>, "Page offset")],
                res = [(200, ListApprovalRequestsResponse, "Approval requests"), err(400, "Invalid status"), e401];
            get get_approval_request "/v1/approval-requests/{approval_request_id}" => "Get an approval request" | "Pending, running, approved (with the call's answer in `result`),\nfailed, denied or expired. The token that asked may read it.",
                params = [approval_request_id],
                res = [(200, ApprovalRequest, "Approval request"), e401, e404];
            post approve_approval_request "/v1/approval-requests/{approval_request_id}/approve" => "Approve an approval request" | "Runs the call once, as the token that asked, and keeps its answer.\nOnly a signed-in person who could make the call themselves may\napprove; API tokens cannot.",
                params = [approval_request_id],
                res = [(200, ApprovalRequest, "Approved; the call ran and `result` holds its answer"), e401, err(403, "An API token, or a person without the right to make the call"), e404, err(409, "No longer pending, or the token was revoked or expired")];
            post deny_approval_request "/v1/approval-requests/{approval_request_id}/deny" => "Deny an approval request" | "The call never runs. A person who could approve it, or the owner of\nthe token that asked, may deny it.",
                params = [approval_request_id],
                res = [(200, ApprovalRequest, "Denied"), e401, err(403, "Not allowed to decide"), e404, err(409, "No longer pending")];
        }
        tag "Webhooks" {
            post github_webhook "/v1/webhooks/github" => "GitHub webhook receiver" | "Receives push/PR events from GitHub and triggers matching pipelines.\nAuthenticated via webhook signature verification.",
                auth = public,
                params = [h("X-Hub-Signature-256", String, "GitHub HMAC signature"), h("X-GitHub-Delivery", Option<String>, "GitHub delivery identifier"), h("X-GitHub-Event", Option<String>, "GitHub event type")],
                body = (serde_json::Value, "GitHub webhook payload", "application/json"),
                res = [(200, WebhookResponse, "Webhook processed"), err(400, "Invalid JSON payload"), err(401, "Invalid signature"), err(413, "Payload exceeds the webhook limit"), e403_remote];
            post gitlab_webhook "/v1/webhooks/gitlab" => "GitLab webhook receiver" | "Receives push/MR events from GitLab and triggers matching pipelines.\nAuthenticated via webhook secret token.",
                auth = public,
                params = [h("X-Gitlab-Token", String, "GitLab webhook token"), h("X-Gitlab-Event-UUID", Option<String>, "GitLab event identifier"), h("X-Gitlab-Event", Option<String>, "GitLab event type")],
                body = (serde_json::Value, "GitLab webhook payload", "application/json"),
                res = [(200, WebhookResponse, "Webhook processed"), err(400, "Invalid JSON payload"), err(401, "Invalid token"), err(413, "Payload exceeds the webhook limit"), e403_remote];
        }
        tag "System" {
            get metrics "/metrics" => "Get Prometheus metrics" | "Returns the daemon's Prometheus exposition payload without session\nauthentication.",
                auth = public,
                res = [(200, String, "Prometheus metrics", "text/plain")];
            get get_runtime_update_status "/v1/system/update" => "Get backend update state" | "Reports whether the backend is managed by the supported macOS launchd\nservice and whether an update is currently running. Requires owner role.",
                res = [(200, RuntimeUpdateStatus, "Backend update state"), e401_unauth, err(403, "Owner role required")];
            post start_runtime_update "/v1/system/update" => "Start a backend update" | "Runs the installed updater and hands restart control to the managed\nmacOS launchd service. Requires owner role.",
                res = [(202, RuntimeUpdateStatus, "Backend update started"), e401_unauth, err(403, "Owner role required"), err(409, "Managed updater unavailable or already running")];
            get get_runtime_update_preflight "/v1/system/update/preflight" => "Check whether a one-click backend update can start" | "Runs the named preflight checks for the managed macOS update\nsupervisor, each with a fix hint. Results are cached for 30 seconds.\nRequires owner role.",
                res = [(200, RuntimeUpdatePreflight, "Backend update preflight checks"), e401_unauth, err(403, "Owner role required")];
        }
        tag "Testers" {
            get list_build_installs "/v1/builds/{build_id}/installs" => "List installs of a build" | "Who downloaded this build's files through an install page, share link\nor latest-build link.",
                params = [build_id],
                res = [(200, ListArtifactInstallsResponse, "Installs, newest first"), e404];
            get list_build_shares "/v1/builds/{build_id}/shares" => "List sends of a build to tester groups",
                params = [build_id],
                res = [(200, ListBuildSharesResponse, "Sends, newest first"), e404];
            post send_build_to_group "/v1/builds/{build_id}/shares" => "Send a build to a tester group" | "Emails each member an install link and sends a browser notification to\nmembers who turned them on. Members without access to the app are\nlisted with no_access and are not sent anything.",
                params = [idempotency, build_id],
                body = SendBuildToGroupRequest,
                res = [(200, BuildShare, "Sent"), e400, err(404, "Build or group not found"), err(409, "Build has not succeeded")];
            get list_latest_install_links "/v1/pipelines/{pipeline_id}/latest-links" => "List latest-build install links of a pipeline",
                params = [pipeline_id],
                res = [(200, ListLatestInstallLinksResponse, "Links"), e404];
            post create_latest_install_link "/v1/pipelines/{pipeline_id}/latest-links" => "Create a latest-build install link" | "A permanent link that always opens the newest successful build of the\npipeline for one platform, optionally on one branch. The url is only\nreturned here.",
                params = [pipeline_id],
                body = CreateLatestInstallLinkRequest,
                res = [(200, LatestInstallLink, "Created"), e400, e404];
            delete delete_latest_install_link "/v1/latest-links/{link_id}" => "Delete a latest-build install link",
                params = [p("link_id", "Link ID")],
                res = [(204, "Deleted"), e404];
            get list_tester_groups "/v1/tester-groups" => "List tester groups",
                res = [(200, ListTesterGroupsResponse, "Groups")];
            post create_tester_group "/v1/tester-groups" => "Create a tester group",
                body = TesterGroupRequest,
                res = [(200, TesterGroup, "Created"), e400, err(403, "Owner or admin only"), err(409, "Name already used")];
            put update_tester_group "/v1/tester-groups/{group_id}" => "Update a tester group",
                params = [p("group_id", "Group ID")],
                body = TesterGroupRequest,
                res = [(200, TesterGroup, "Updated"), e400, err(403, "Owner or admin only"), e404, err(409, "Name already used")];
            delete delete_tester_group "/v1/tester-groups/{group_id}" => "Delete a tester group",
                params = [p("group_id", "Group ID")],
                res = [(204, "Deleted"), err(403, "Owner or admin only"), e404];
            get list_recent_feedback "/v1/feedback/recent" => "List recent tester feedback" | "Feedback on builds of apps I can see, newest first.",
                params = [q("days", Option<i64>, "How far back, 1 to 30 days. Default 7.")],
                res = [(200, ListRecentFeedbackResponse, "Feedback")];
            post create_device_registration "/v1/pipelines/{pipeline_id}/device-registrations" => "Start registering an iPhone or iPad" | "Returns a profile url to open on the device. Installing the profile\nsends its UDID back and registers it on the pipeline's Apple team.",
                params = [pipeline_id],
                body = CreateDeviceRegistrationRequest,
                res = [(200, DeviceRegistration, "Started"), e404, err(409, "Pipeline cannot register devices"), err(412, "Needs an HTTPS public URL")];
            get get_device_registration "/v1/device-registrations/{registration_id}" => "Get a device registration",
                params = [p("registration_id", "Registration ID")],
                res = [(200, DeviceRegistration, "Registration"), e404];
            get get_web_push_config "/v1/web-push/config" => "Get browser push settings",
                params = [q("endpoint", Option<String>, "This browser's push endpoint, to report whether it is subscribed.")],
                res = [(200, WebPushConfig, "VAPID public key")];
            post subscribe_web_push "/v1/web-push/subscriptions" => "Subscribe this browser to push notifications",
                body = WebPushSubscriptionRequest,
                res = [(204, "Subscribed"), e400];
            post unsubscribe_web_push "/v1/web-push/unsubscribe" => "Unsubscribe a browser from push notifications",
                body = WebPushUnsubscribeRequest,
                res = [(204, "Unsubscribed")];
            post send_test_web_push "/v1/web-push/test" => "Send a test push notification to my browsers",
                res = [(202, "Sent"), err(502, "No browser accepted it")];
        }
        tag "Scoped Download Tokens" {
            post create_scoped_download_token "/v1/artifacts/{artifact_id}/scoped-token" => "Create scoped download token" | "Generates a scoped, time-limited download token for a specific artifact.\nThe token can be shared with external users who don't have an account.",
                params = [artifact_id],
                body = CreateScopedDownloadTokenRequest,
                res = [(200, CreateScopedDownloadTokenResponse, "Scoped download token created"), e404_artifact, e410_artifact];
            get list_scoped_download_tokens "/v1/artifacts/{artifact_id}/scoped-tokens" => "List scoped download tokens" | "Lists all scoped download tokens for a specific artifact, including expired and revoked ones.",
                params = [artifact_id],
                res = [(200, ListArtifactDownloadTokensResponse, "List of scoped download tokens")];
            delete revoke_scoped_download_token "/v1/artifact-tokens/{token_id}" => "Revoke scoped download token" | "Revokes a scoped download token so it can no longer be used.",
                params = [p("token_id", "Download token ID")],
                res = [(200, RevokeArtifactDownloadTokenResponse, "Token revoked"), err(404, "Token not found")];
            get download_via_scoped_token "/install/artifact/{token}" => "Download via scoped token" | "Downloads an artifact using a scoped download token. No session auth required —\nthe token itself is the authorization. For S3/R2 storage, redirects to a presigned URL.",
                auth = public,
                params = [p("token", "Scoped download token")],
                res = [(307, "Temporary redirect to presigned download URL"), e401_tok, e410_artifact, err(500, "Artifact delivery failed"), err(503, "Artifact storage is not configured")];
            get download_via_scoped_token_v1 "/v1/artifacts/dl/{token}" => "Download via scoped token from the versioned route" | "Resolves a time-limited path token and redirects to the backing storage\nURL. The token is the authorization; no session bearer token is used.",
                auth = public,
                params = [p("token", "Scoped download token")],
                res = [(307, "Temporary redirect to the artifact download URL"), err(401, "Invalid, expired, or consumed token"), e410_artifact, err(500, "Artifact delivery failed"), err(503, "Artifact storage is not configured")];
        }
    }
}
