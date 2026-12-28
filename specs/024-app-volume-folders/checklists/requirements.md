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
- [x] Lost-folder recovery checks the replacement, preserves surviving data, warns about consistency and requires explicit consent.
- [x] The default and selected copy destinations have the same snapshot, skip, rollback and retention rules. Tests cover actual capacity, overlap, substitution and confined cleanup.
- [x] Removal retains data. Individual deletion checks a detached volume's identity and leaves the installed app, active volumes and surrounding storage intact.
- [x] The specification bounds its scope and identifies dependencies without unresolved placeholders.

## Feature Readiness

- [x] Story 1 and SC-001, SC-003 and SC-006 cover eligibility, role boundaries and validation under FR-001 through FR-004 and FR-008.
- [x] Story 2 and SC-002 through SC-004 cover recovery, retention, reuse and confined deletion under FR-003 through FR-007.
- [x] Story 3 and SC-005 check independent dispositions and grants in both interfaces, incomplete answers, and the fate of a candidate-only replacement across rollback and retry.
- [x] The decision record lists the approved scope. The roadmap and spec map mark the specification ready for implementation and the build unscheduled.
