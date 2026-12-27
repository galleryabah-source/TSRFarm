# Smart Tani AI — Product Blueprint

**Status:** Draft for product and engineering review  
**Product:** Commercial Agricultural Intelligence SaaS

## 1. Vision
Build a platform that helps growers and agribusiness operators manage crop cycles, observe plant development, plan care activities, screen possible plant-health issues, and evaluate farm performance using consistent field data and evidence-based recommendations.

Core loop: **Observe → Interpret → Recommend → Act → Evaluate → Learn**.

## 2. Product decisions
| Dimension | Decision |
|---|---|
| Target users | Individual farmers, farmer groups, agribusiness, companies, institutions |
| Crop coverage | Multi-crop and variety-aware |
| Monitoring | Hybrid: manual, image/AI, weather, IoT |
| Client platforms | Web and Android |
| Business model | Subscription SaaS with optional usage-based add-ons |
| Initial architecture | Modular monolith + asynchronous workers |
| Primary datastore | PostgreSQL |

## 3. Personas
- **Individual farmer:** crop registration, daily tasks, photos, reminders, practical guidance.
- **Group administrator:** members, farms, field oversight, consolidated reporting.
- **Farm manager:** plot operations, assignments, input usage, risk and harvest visibility.
- **Agronomist / extension worker:** crop histories, diagnosis review, recommendations, portfolio monitoring.
- **Enterprise administrator:** organization governance, access, integrations, audit, subscription and usage.

## 4. Product domains
### Identity and tenant management
Secure user identity, tenants, memberships, roles, resource scopes, invitations, account recovery, tenant settings, and subscription entitlements.

### Farm and plot management
Farm profiles, location, area, plot subdivision and boundaries, soil/media, irrigation, cultivation method, team assignments, and baseline documentation.

### Crop catalog and knowledge
Species, local/scientific names, varieties, configurable growth stages, crop-specific metrics and units, cultivation references, and versioned care templates.

### Planting-cycle management
A planting cycle is the canonical operational record for a crop planted in a plot. It carries variety, dates, population, production method, lifecycle status, and linked observations, tasks, treatments, and harvests.

### Growth monitoring
Manual measurements, structured observations, photos, stage assessments, symptoms, sensor-linked readings, and historical comparisons.

### Care and task management
Versioned care templates, scheduled and assigned tasks, irrigation, nutrition, pruning, weeding, scouting, sanitation, treatment records, completion evidence, and follow-up evaluation.

### AI Plant Doctor
Image-based symptom screening, differential hypotheses, uncertainty, additional inspection questions, human review, model/version traceability, and safe escalation. A photo classification is not a definitive diagnosis.

### Agronomy assistant
Retrieval-augmented responses from curated sources, scoped by crop, variety, stage, locality, and production system. Material claims must cite source references and disclose uncertainty.

### Weather intelligence
Provider-attributed observations and forecasts, rainfall, temperature, humidity, wind, and contextual advisory alerts.

### IoT
Device identity, ownership, location, calibration, health, authenticated telemetry, normalized metrics, and historical readings.

### Harvest and farm economics
Harvest batches, quantity, units, grade, sales, input/labor/logistics expenses, yield per area, and cycle-level economics.

### SaaS operations
Plans, entitlements, subscriptions, payment events, AI/storage/device usage metering, support tooling, tenant export and deletion lifecycle.

## 4A. Core independence and data intelligence principles

TSRFARM is a database-driven agricultural operations platform. The application must remain fully usable for its core workflows without IoT devices, an MQTT broker, AI cloud services, local/Offline AI models, weather providers, basemap tiles or external GIS endpoints. Manual workflows, deterministic rules, approved knowledge, farm/plot management, crop cycles, observations, care tasks, harvest, inventory, finance and reporting remain available.

IoT, AI, weather providers and external GIS services are optional enrichment adapters, not core runtime dependencies. Their outages must not block PostgreSQL transactions or fail unrelated screens and APIs. Missing, stale, disabled and unavailable states must be explicit.

During development and throughout product operation, the platform must continuously collect, import, generate, normalize, validate, version and maintain the data and information needed by its engines. PostgreSQL/PostGIS is the durable canonical store for approved operational data, curated knowledge, weather evidence and spatial records. AI may assist research, extraction and analysis, but generated output is candidate material until provenance, schema, deduplication, applicability and review gates pass. Published knowledge must remain usable by deterministic application services with AI disabled.

## 5. Navigation
**Web:** Overview, Farms, Plots, Crop Cycles, Monitoring, Care Calendar, AI Agronomist, Sensors, Harvest, Farm Economics, Reports, Organization and Billing.

**Android:** Home, My Farms, Capture Observation, Care Tasks, AI Plant Doctor, Sync Status, Profile.

Field workflows must minimize interaction count and work under intermittent connectivity.

## 6. AI result contract
Store tenant and crop-cycle context, input asset references/checksums, workflow and model version, inference time, structured output, uncertainty, retrieved sources, human review state, and follow-up outcome where available.

Never silently convert model output into confirmed agronomic fact. High-impact or uncertain recommendations require appropriate expert validation. Chemical recommendations require verified current registration and label conditions.

## 7. Commercial packaging
Indicative packages, subject to market validation:
| Package | Customer | Possible entitlements |
|---|---|---|
| Starter | Individual farmers | Limited farms/cycles, records, reminders |
| Professional | Productive farmers | More plots, analytics, AI quota |
| Group / Business | Farmer groups and agribusiness | Multi-user, roles, organization dashboard |
| Enterprise | Companies/institutions | Custom integration, advanced controls, support |

Meter usage by active farms/plots, seats, active cycles, AI credits, storage, and connected devices. Prevent unbounded variable-cost usage.

## 8. Success metrics
**Product:** active tenants/users, farms, plots and cycles, activation, time-to-first-observation, care-task completion, 30/90-day retention.

**Agronomy:** observation completeness, expert agreement with AI screening, uncertainty calibration, yield per area where verified, input cost per cycle, treatment outcomes.

**SaaS:** MRR/ARR, conversion, churn, ARPA, cost per tenant, AI cost per diagnosis, gross margin.

Agronomic impact claims require a defined baseline and comparison method; engagement alone does not prove yield improvement.

## 9. Release boundaries
MVP focuses on tenant-safe farm and crop-cycle data, monitoring, care tasks, and offline capture. AI, IoT, predictive yield, marketplace, and advanced automation follow after data quality and field workflows are validated.