# TSRFARM UI/UX Design System

**Status:** Canonical design contract — implementation baseline  
**Product:** TSRFARM · Smart Tani AI  
**Reference baseline:** The two owner-provided visual references: (1) operational dashboard, (2) public SaaS website with feature, pricing, registration and login surfaces.  
**Change policy:** Any intentional deviation from this contract requires product-owner approval and an update to this document.

## 1. Design principles

1. One product, one visual language. Authenticated pages, public pages and responsive layouts share the same tokens and component rules.
2. The owner-provided references are the visual source of truth. Do not reinterpret the product into a dark-sidebar dashboard or unrelated visual theme.
3. Prefer real application components and live API data over decorative mockups. Never present fabricated operational metrics, weather, IoT readings, testimonials, pricing, availability or AI recommendations as real.
4. Keep information density high enough for farm operations while preserving clear hierarchy and accessible contrast.
5. GIS is a primary operational surface, not a decorative background.
6. Responsive behavior must preserve task completion and data visibility on desktop, tablet and mobile.

## 2. Brand and visual identity

- Product name: **TSRFARM**
- Descriptor: **Smart Tani AI**
- Primary identity: agricultural green, white and light neutral surfaces.
- Authenticated application sidebar: **light** (white / very light neutral), never dark green as the default navigation surface.
- Main canvas: very light cool-neutral background.
- Cards: white surfaces, subtle neutral borders, restrained shadows and rounded corners.
- Green is reserved for primary actions, active navigation, healthy/success states and positive growth indicators. Statuses must also use text/icons, not color alone.

### Color tokens

| Token | Value | Use |
|---|---|---|
| brand-950 | #063B20 | Deep brand accent, logo detail |
| brand-900 | #07552B | Strong brand text/accent |
| brand-800 | #087C35 | Primary brand / primary action |
| brand-700 | #149447 | Hover / emphasis |
| brand-100 | #DDF2E2 | Soft brand surface |
| brand-50 | #F0F8F2 | Selected / subtle brand surface |
| canvas | #F4F7F5 | Application page background |
| surface | #FFFFFF | Cards, panels, navigation |
| surface-muted | #F8FAF9 | Secondary panels |
| ink | #17231C | Primary text |
| muted | #66736B | Secondary text |
| line | #E1E8E3 | Borders and separators |
| danger | #C93636 | Critical/overdue |
| warning | #B7791F | Warning |
| info | #2563A6 | Informational |
| success | #16834A | Healthy/success |

## 3. Typography and shape

- Use the existing Inter/system sans-serif stack; do not introduce a second display font without approval.
- Use sentence case for Indonesian UI labels. Avoid all-caps navigation labels.
- Page title: 24–32 px desktop, 22–26 px mobile; strong but not oversized.
- Section title: 16–20 px; card title: 14–16 px; helper/meta: 12–13 px.
- Base body: 14–16 px with readable line-height.
- Card radius: 14–18 px; controls: 9–12 px; pill radius: full.
- Borders are subtle. Shadows are low elevation and must not replace borders for structure.
- Spacing scale: 4, 8, 12, 16, 20, 24, 32, 40, 48 px.

## 4. Authenticated dashboard composition

The desktop dashboard follows the owner reference's hierarchy:

1. **Light sidebar:** TSRFARM mark and Smart Tani AI descriptor; Dashboard, Kebun & Lahan, Budidaya, Care Task, Kesehatan Tanaman, Panen, Persediaan, Penjualan, Keuangan (Ledger), Analitik & Laporan, Ensiklopedia Tanaman, IoT & Monitoring, AI Assistant, Pengaturan. Active item uses soft/solid brand-green emphasis on a light navigation surface. Role permissions determine visibility and server authorization remains authoritative.
2. **Top header:** greeting, page context, global search, notification entry point and signed-in user/role.
3. **KPI row:** total land, active crop batches, today's care tasks, harvest projection and weather. Render only when the corresponding data source is available; label period and unit explicitly.
4. **Primary GIS workspace:** large farm map with plot boundaries, labels, crop/area metadata and clear map controls. Empty, loading, error and no-coordinate states must be designed explicitly.
5. **Care Task panel:** today's due tasks, assigned person, schedule, status and overdue treatment. Actions must call real endpoints and enforce role/assignment rules.
6. **Operational intelligence column:** weather, IoT telemetry and alerts. Show sensor/provider timestamp, unit, stale/offline status and data provenance. Never fabricate a reading.
7. **Analytics row:** productivity trend, production mix and recent activity. Each chart must identify period, units and source.
8. **Lifecycle strip:** Planning → Planting → Care → Harvest → Inventory → Sales → Ledger & Analytics. Display actual lifecycle state and permitted next action.

### Responsive behavior

- Desktop (>= 1200 px): light sidebar fixed/anchored; KPI row; GIS and care task in primary workspace; intelligence panels in the right column; lifecycle across the bottom.
- Tablet (768–1199 px): sidebar may collapse to an accessible rail; right-column panels move below primary GIS/task region; KPI cards wrap.
- Mobile (< 768 px): navigation becomes a drawer/bottom navigation appropriate to the existing app architecture; cards stack; GIS remains usable with touch controls; tables become readable cards or controlled horizontal scrollers; no horizontal page overflow.
- Do not hide critical alerts, task status or offline-sync state on smaller screens.

## 5. Public SaaS and authentication surfaces

The second owner reference defines the public visual family:
- White/light header with TSRFARM logo, Beranda, Fitur, Harga, Solusi, Dukungan, Blog, Masuk and Daftar Gratis.
- Landing hero: agricultural imagery, clear Indonesian value proposition, concise explanation and primary/secondary CTA.
- Feature grid: Kebun & Lahan (GIS), Budidaya, Care Task, IoT Monitoring, AI Assistant, Analitik & Laporan.
- How-it-works sequence, plan comparison and supporting content use the same card, typography, color and spacing tokens.
- Registration/login panels share the same brand mark, light surfaces, control geometry and green primary CTA.
- Do not invent plan prices, trial terms, social proof, user counts or uptime claims. Display only approved commercial data.
- Auth forms must retain accessible labels, validation, password visibility, recovery path and clear error states.

## 6. Component contracts

Build reusable components rather than page-specific lookalikes:
- AppShell, SidebarNavigation, Topbar, PageHeader
- MetricCard, StatusBadge, EmptyState, LoadingState, ErrorState
- GISWorkspace, PlotLegend, MapControl
- CareTaskCard, TaskStatus, LifecycleStepper
- WeatherCard, IoTMetricCard, AlertList
- TrendChart, CompositionChart, ActivityFeed
- PublicHeader, HeroSection, FeatureCard, PricingCard
- AuthCard, FormField, FormError

Component API/state must be data-driven. Avoid copying CSS values into individual pages; consume design tokens. Components must not infer permissions from presentation state.

## 7. Accessibility and interaction

- Target WCAG 2.2 AA contrast and keyboard operation.
- Every icon-only control has an accessible name and visible focus.
- Do not encode status by color alone.
- Respect reduced-motion preference.
- Use semantic headings, landmarks, labels and descriptive validation.
- Destructive and financial actions require clear confirmation and server authorization.
- Map interactions must have a keyboard-accessible alternative list of plots.

## 8. Data integrity in UI

- Values are rendered from authenticated tenant-scoped API responses.
- Units and reporting periods are explicit; use Asia/Jakarta for farm operational dates unless a farm-specific timezone is returned by the API.
- Pending offline writes are visibly distinct from server-confirmed records.
- Stale IoT/weather data must be marked stale with last-received time.
- AI output must be labeled as AI-generated evidence/advice and must not be represented as a verified agronomic diagnosis.
- Financial data visibility follows server-side capability checks; hiding a card is not authorization.

## 9. Visual regression and change control

Before accepting UI changes:
1. Capture desktop (1440×900), tablet (1024×768) and mobile (390×844) screenshots for the changed route.
2. Compare against the owner references and this contract: light sidebar, green/white identity, dashboard hierarchy, GIS focal point, card geometry and typography.
3. Verify loading, empty, error, permission-denied and populated states.
4. Run lint, typecheck, unit and browser E2E checks applicable to the changed surface.
5. Review screenshot diffs. Any intentional deviation is documented; accidental drift is fixed before approval.

## 10. Explicit non-goals

- Do not create a dark-sidebar visual theme as the default.
- Do not generate a different design language per module.
- Do not use AI-generated screenshots as a substitute for working UI.
- Do not populate the dashboard with invented demo metrics in production.
- Do not merge or deploy based only on visual approval; functional, authorization, data-integrity and release gates remain mandatory.
