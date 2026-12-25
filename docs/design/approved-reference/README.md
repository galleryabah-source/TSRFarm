# TSRFARM — Approved UI/UX Reference

Status: approved by the product owner on 2026-12-25.

These references are the canonical visual baseline for TSRFARM. Implementations must follow the supplied screenshots as-is. Do not redesign, reinterpret, or replace the visual direction without explicit approval.

## Required reference assets

| Asset | Intended content | Status |
|---|---|---|
| `dashboard-operasional.webp` | Operational farm dashboard, GIS map, care tasks, IoT monitoring, AI assistant, productivity and lifecycle | Pending binary upload |
| `website-public-tsrfarm.webp` | Public SaaS website, feature overview, workflow, pricing, registration and login | Pending binary upload |

## Implementation constraints

- Preserve the approved green visual identity, layout, navigation hierarchy, component composition, and information density.
- Dashboard must follow the operational dashboard reference.
- Public website and authentication surfaces must follow the public website reference.
- Treat these screenshots as the acceptance baseline for subsequent UI implementation and visual QA.
- Do not merge this branch into `main` or deploy to production without explicit product-owner approval.

## Source image note

The two source uploads are WebP image data despite their original `.png` filename suffixes. Preserve them as WebP when adding the binary assets to this directory.
