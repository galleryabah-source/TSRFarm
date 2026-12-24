# TSRFARM — Public SaaS Website & Application UI/UX Reference

**Status:** Approved visual direction; implementation specification for product/design review  
**Reference priority:** Primary visual reference (100% design-direction reference), subject to usability, accessibility, security, and engineering validation.  
**Scope:** Public marketing website, registration/authentication journeys, and authenticated farm operations application.

## 1. Visual direction

Use the approved TSRFARM visual concepts as the primary visual direction:
- Botanical green as the primary brand color, supported by white/off-white surfaces, restrained neutral grays, and semantic status colors.
- Modern, professional agricultural SaaS appearance: clear typography, generous spacing, rounded cards, restrained shadows, consistent iconography, strong information hierarchy.
- Real product UI composition, not a generic promotional template. Marketing screenshots must represent actual implemented capabilities; label prototypes/demo data clearly.
- Desktop-first operational density where appropriate, with fully responsive tablet/mobile layouts and touch-friendly field workflows.
- Indonesian is the initial interface language; structure copy and components to support future localization.

The visual reference is a direction, not permission to copy illustrative claims, metrics, testimonials, weather, prices, or feature availability as factual production content.

## 2. Public website information architecture

Required public routes:
- `/` — Landing page and primary conversion entry.
- `/fitur` and feature detail routes — capability overview with honest availability labels.
- `/solusi` — use cases for individual growers, farmer groups, farm managers, agronomists, and agribusiness.
- `/harga` — plans, limits, entitlements, billing terms, FAQs; prices and plan limits must come from approved product configuration, never mockup literals.
- `/tentang` — product mission, operating principles, and team/company information when verified.
- `/blog` — educational articles and product updates.
- `/kontak` or support route — contact and support channels.
- `/daftar` — account and tenant registration.
- `/masuk` — sign-in.
- `/lupa-password` and reset/verification routes — account recovery.
- `/syarat-layanan` and `/privasi` — legal documents.

Landing page sections:
1. Header with TSRFARM logo, Beranda, Fitur, Harga, Solusi, Dukungan/Blog, Masuk, and prominent Daftar Gratis CTA.
2. Hero: concise value proposition, product description, primary registration CTA, secondary demo CTA, and genuine product screenshot.
3. Trust/value strip: only verifiable product principles and capabilities.
4. Feature overview: GIS farm/plot management, cultivation cycle, Care Task, Plant Health, AI assistance, IoT, harvest/inventory, sales/economics, analytics.
5. How it works: register tenant → configure farm/plots → create crop cycle → record observations/tasks → evaluate harvest and economics.
6. Role/use-case sections and operational workflow examples.
7. Product preview/screenshots based on implemented UI.
8. Pricing/plan comparison sourced from approved entitlements.
9. Verified testimonials or pilot stories; omit section content until consent and evidence exist.
10. FAQ, final CTA, and footer with legal/support links.

## 3. Registration and account journeys

Registration should collect only required information, explain tenant/workspace creation, validate email, enforce password/security policy, and present terms/privacy consent. Define whether a registrant creates a new tenant or accepts an invitation; prevent accidental duplicate tenant creation. Do not grant cross-tenant access or elevated role privileges from client-supplied fields. Initial tenant owner assignment must be server-authorized and auditable.

Sign-in, verification, password recovery, invitation acceptance, and logout must have explicit loading, success, error, expired-link, and retry states. Avoid leaking whether an email belongs to an account. Social login is optional and must not be shown until provider configuration and callback security are implemented.

After registration, use an onboarding wizard:
1. Create or join tenant/workspace.
2. Set farm profile and location.
3. Add plots/blocks and area.
4. Select crop/catalog and start a planting cycle.
5. Invite team members and assign least-privilege roles.
6. Open the operational dashboard with contextual next steps.

## 4. Authenticated application UI/UX

The operational app uses a persistent navigation shell, tenant/workspace context, role-aware navigation, global search where supported, notifications, profile/settings, and clear active-tenant identity. Core information architecture:
- Dashboard / Overview.
- Kebun & Lahan (farm, plot, GIS).
- Siklus Tanam / Budidaya.
- Monitoring / Observasi.
- Care Calendar / Care Task.
- Kesehatan Tanaman / Plant Health.
- AI Agronomist / Plant Doctor (clearly marks uncertainty and review state).
- IoT / Sensors.
- Panen.
- Persediaan / Inventory.
- Penjualan and Farm Economics / Ledger.
- Analitik & Laporan.
- Ensiklopedia Tanaman / Knowledge.
- Organization, Members, Roles, Subscription/Billing, Audit, and Settings (permission-gated).

Dashboard direction: GIS-first map as a primary operational surface, with concise KPI cards, due/overdue Care Tasks, plant-health alerts, weather context, sensor status, production/harvest summaries, and AI insights. Cards must link to the underlying records and honor tenant/resource authorization. No hardcoded sample KPIs in production.

## 5. Design system and component requirements

Define design tokens for color, typography, spacing, radii, elevation, borders, breakpoints, and motion. Build reusable components for:
- Header/sidebar/mobile navigation and page headers.
- Buttons, links, form fields, selects, date/time, upload, search, filters.
- KPI cards, charts, status chips, alerts, empty/loading/error states.
- Data tables with pagination, sorting, filtering, and mobile alternatives.
- GIS map controls, plot markers, legends, detail drawers.
- Task cards, lifecycle stepper, observation/media cards, confirmation dialogs.
- Toasts, dialogs, drawers, tooltips, breadcrumbs, and permission-denied states.

Use semantic HTML, keyboard navigation, visible focus, adequate contrast, accessible labels, reduced-motion support, and WCAG 2.2 AA as the target. Do not encode status by color alone. Forms require inline validation and clear server error handling.

## 6. Responsive behavior

- Desktop: persistent sidebar and multi-column operational dashboard.
- Tablet: collapsible navigation and adaptive two-column layouts.
- Mobile: compact navigation, single-column cards, full-width field forms, map/list toggle, camera-first observation and task evidence workflows.
- Preserve essential workflows under intermittent connectivity where offline capabilities exist; never imply offline support where it is not implemented.

## 7. Content, SEO, performance, and analytics

Public pages need unique titles/descriptions, canonical URLs, semantic headings, Open Graph metadata, sitemap/robots policy, structured data only when factual, optimized responsive images, and fast first render. Public marketing analytics must respect consent/privacy requirements. Authenticated tenant data must never be exposed to public indexing, analytics payloads, or marketing scripts.

## 8. Product truth and security constraints

- Marketing feature claims, screenshots, plan limits, pricing, testimonials, uptime claims, and agronomic outcome claims require evidence and product-owner approval.
- Public routes and authenticated routes must be explicitly separated.
- Registration, invitations, tenant selection, membership, roles, billing entitlements, and resource access are server-authoritative.
- Enforce tenant isolation, RLS, route authorization, object-level checks, auditability, and safe session handling across all paths.
- UI visibility is not authorization. Every API and data operation must enforce policy server-side.
- Never expose secrets, signed media URLs, private tenant information, or internal diagnostics in public pages.

## 9. Acceptance gates

1. Approved sitemap, user journeys, responsive wireframes, and visual tokens.
2. Component library and high-fidelity page designs for landing, features, pricing, registration, login, recovery, onboarding, dashboard, and core operational modules.
3. Design review against the reference at desktop, tablet, and mobile breakpoints.
4. Accessibility, content truth, SEO, and performance review.
5. Registration/invitation/authentication E2E and tenant-isolation regression tests.
6. Visual regression snapshots for critical public and authenticated routes.
7. Product-owner approval before release; no production deployment or migration implied by this design document.

## 10. Delivery sequencing

Build the public marketing shell and authenticated application shell as separate route/layout boundaries within the same product ecosystem. Prioritize design tokens and shared components, then public landing/conversion pages, auth/onboarding, and finally module-by-module operational UI. Backend contracts, canonical lifecycle, data integrity, and security gates remain authoritative; visual work must not bypass or weaken them.
