# Inventix

Inventory management, forecasting, and replenishment platform.

## Architecture Overview

Inventix is organized as a monorepo containing separate web, API, and AI services.

- **Web App (`apps/web`)**: PB
- **API Service (`apps/api`)**: Madara
- **AI Service (`apps/ai-service`)**: Zogeke

## Project Structure

```text
apps/
├── web/          # Frontend application
├── api/          # Backend API service
└── ai-service/   # AI and forecasting service

database/
├── migrations/
└── seed/

packages/
├── config/
├── shared-types/
└── validation/

scripts/
├── generate-sales-data.py
├── reset-database.ts
└── seed-demo-data.ts

docs/
├── ai-methodology.md
├── api-contract.md
├── architecture.md
├── business-rules.md
├── database-design.md
└── team-responsibilities.md