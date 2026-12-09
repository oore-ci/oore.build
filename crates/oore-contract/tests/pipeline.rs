//! Consolidated integration test harness for `.oore.yaml` pipeline import,
//! migration, golden plan, and schema parity checks.
//!
//! Keeping these suites in one integration test binary avoids linking and
//! launching four separate test executables on every `cargo test` run.

mod pipeline {
    mod import;
    mod migrate;
    mod plans;
    mod schema;
}
