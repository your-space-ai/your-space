# Repository Guidance

Before creating or changing a specification, technical plan, or public integration contract, read
the [constitution](.specify/memory/constitution.md) and the
[project-wide architecture and product decisions](docs/architecture/decisions.md).

Keep shared decisions in the project-wide record. Feature specifications under `specs/` define
their own delivery scope and acceptance criteria and should link to shared direction.

Update the decision record when an agreed cross-feature decision changes, preserving the rationale
and distinguishing accepted, open, and superseded decisions. Accepted future direction is not a
claim of implementation and does not automatically expand an individual feature's scope.

Keep the [roadmap](docs/roadmap.md) as a derived delivery view of the decision record. When agreed
direction, sequencing, or verified delivery status changes, update the affected roadmap entries
in the same PR. Preserve the distinction between agreed order, unscheduled direction, and candidates;
keep rationale in decisions and acceptance criteria in specifications.

The [architecture overview](docs/architecture/overview.md) diagrams the running system layer by
layer. When a decision adds, removes, or moves a component, layer, or request path, update the
overview in the same change.

Keep the maintained documentation to the reference set: the README, `docs/install/`, `docs/operate/`, `docs/apps/`,
`docs/maintainers/`, the decision record, roadmap, architecture overview, glossary and `specs/`.
In-depth explanations of how the code works come from the generated
[DeepWiki](https://deepwiki.com/your-space-ai/your-space). Don't add hand-written walkthroughs of
internals; steer DeepWiki instead by editing its page plan and notes in `.devin/wiki.json`
(at most 30 pages). When a change adds, removes or renames a subsystem, update that file in the same PR.

The [spec map](specs/README.md) records journey numbers, dependencies and build order.
Keep each roadmap outcome under the product area it belongs to. Record its delivery stage there
and link its journey when one exists. When a change in scope or timing affects a journey,
update the corresponding spec map entry in the same change.

Structure the roadmap as nested checklists: high-level capabilities contain specific functionality.
Check off only delivered, verified work; retain completed entries with a completion date and
implementation PR or release link. A parent is complete only when its in-scope children and the
combined capability are complete. Preserve deferred or replaced work explicitly rather than deleting
its history or marking it complete.

When a feature specification referenced through an in-review PR is merged, replace its PR links
in the roadmap and release guide with links to the maintained specification.

The documentation in `docs/` is published with Mintlify from `docs/docs.json`. Give each page a
`title` in front matter instead of a `#` heading, add new pages to the navigation in `docs/docs.json`,
and link to files outside `docs/` with full `https://github.com/your-space-ai/your-space/blob/main/...`
URLs, because the site only serves `docs/`. Name a folder's landing page `index.md`, not `README.md`,
which Mintlify doesn't publish. Check changes with `npx mint@4 validate` and
`npx mint@4 broken-links --check-anchors` from `docs/`; the **Docs** workflow runs both on pull requests that change `docs/`.

Write pull request descriptions with the [template](.github/pull_request_template.md). Its visible
part answers three questions in a minute: what the PR changes and why (Summary), where to look
(Review focus), and what the reviewer must decide (Decisions needed). Keep it to about a screen.
Everything else goes in collapsed sections, and a section that doesn't apply is left out. CI, code
review and visual evidence show in the PR's checks, so the description doesn't repeat them. Keep
the description current as the PR changes rather than appending history.

For local checks and hosted CI behavior, read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[contributor CI guide](docs/maintainers/contributor-ci.md). Every pull request reports
**Contribution checks**, including DCO and migration-order validation. Public code pull requests
exercise Compose and Chromium on disposable GitHub-hosted runners with synthetic accounts and apps.
A maintainer may need to approve a fork's workflow run; contributors need no project credentials.

The **Browser tests** workflow skips drafts and starts when a pull request is marked ready.
CodeRabbit reviews drafts and pull requests against any base branch. CI configuration and
documentation changes can skip product checks according to the workflow's path filters; check the
current configuration and logs for the exact head. Argos receives selected synthetic Chromium
screenshots only when configured and when the browser job runs. Use a local evidence run for HTML
reports and video. See CONTRIBUTING.md for skip conditions and the contributor CI guide for required checks.

## Comments, documentation and pull request text
- Write complete sentences with a subject and a verb. Don't write fragments, and don't drop the subject from the start of a sentence, as in "Used only on main."
- Start with what the code does, then give the reason.
- Use the noun where "it" or "this" could point at two things.
- Don't put a colon in the middle of a sentence to introduce a list or a point. Write a second sentence, or join the two with "because", "so" or "such as".
- Use the ordinary technical word, such as overwrite, stale, race or lock, instead of describing around it.
- Say only what a reader can't see in the code next to the comment, usually in one to three sentences. Don't restate the code.
