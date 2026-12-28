# Specification Quality Checklist for App Volume Folders

**Purpose**: This checklist reviews the specification before planning.

**Created**: 2026-12-27

**Feature**: [Choose a host folder for an app volume](../spec.md)

## Content Quality

- [x] The owner journeys use the existing install review and operator command.
- [x] A synthetic Git hosting app demonstrates independent placement and shared read-only access.
- [x] The specification describes observable results and distinguishes the runtime's checks from the deployment's responsibilities.
- [x] The required template sections are complete.

## Requirement Completeness

- [x] Each story has its own acceptance scenarios and independent test.
- [x] The requirements cover default behavior, multiple placements, protected paths and caller authority.
- [x] Fresh claims, verified remounts, lost assignments and interrupted operations have distinct outcomes.
- [x] Backup, restore, snapshot, skip and rollback coverage matches the corresponding operation at default placement.
- [x] Removal retains data. Explicit deletion clears verified contents at both placements and preserves surrounding storage.
- [x] The specification bounds its scope and identifies dependencies without unresolved placeholders.

## Feature Readiness

- [x] Story 1 and SC-001, SC-003 and SC-006 cover eligibility, role boundaries and validation under FR-001 through FR-004 and FR-008.
- [x] Story 2 and SC-002 through SC-004 cover recovery, retention, reuse and confined deletion under FR-003 through FR-007.
- [x] Story 3 and SC-005 cover per-volume Keep or Remove, separate approval of every required binding, cancellation, rollback and safe retries under FR-007.
- [x] The decision record distinguishes agreed behavior from the proposed folder boundary, detached-volume handling, copy location and CLI behavior. The roadmap and spec map mark the build as unscheduled.
