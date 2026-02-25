# Cashbridge — UI/UX Audit + Rediseño implementable

## Contexto y stack detectado

- **Framework:** Next.js 14 con App Router (`app/`), React 18 y TypeScript. Estilos en CSS global plano (sin Tailwind, sin shadcn, sin MUI).  
- **Arquitectura UI actual:** páginas server-rendered con formularios clásicos `method="POST"` y algunos componentes cliente (`PositionCard`) para live updates.  
- **Rutas actuales clave:** `/login`, `/dashboard`, `/admin`, `/setup` y APIs en `/api/*`.
- **Posicionamiento actual de producto:** dashboard para LYBI con onboarding por oficina, no existe aún flujo self-serve de wallet/deposit/bridge/trade/earn.

---

## 1) Relevamiento

### Stack UI y patrones

- **UI toolkit:** sin librería de componentes; se usa `app/globals.css` con clases utilitarias del proyecto (`.card`, `.btn`, `.navbar`, etc.).
- **Tipografía:** Inter vía Google Fonts en `layout.tsx`.
- **Interacción:** enfoque SSR + forms simples, con una sola pieza de microinteracción real (`PositionCard` anima valor cada 10ms y hace polling de precio).
- **Accesibilidad:** base correcta (labels/inputs), pero faltan `focus-visible`, jerarquía ARIA en navegación principal, estados robustos y contrastes semánticos auditados.

### Pantallas clave (estado actual + target)

- **Existentes hoy:**
  - Login (`/login`)
  - Dashboard de posición (`/dashboard`)
  - Admin interno (`/admin`)
  - Setup inicial (`/setup`)
- **Happy path objetivo (producto financiero moderno):**
  1. Conectar wallet
  2. Depositar/on-ramp
  3. Swap/Bridge
  4. Earn/Yield
  5. Activity/Withdraw + receipt

### Gap principal

El producto actual cubre **solo parte del paso 4 (vista de posición)** y algo de admin operativo; faltan bloques críticos de trading UX: fee transparency, confirmación por pasos, red/slippage/ETA/riesgo, trazabilidad completa de actividad y navegación orientada a tareas.

---

## A) Mapa de navegación (propuesto)

### IA primaria (mobile-first + desktop adaptable)

- **Bottom tabs (persistentes):**
  1. **Portfolio**
  2. **Trade**
  3. **Earn**
  4. **Activity**
  5. **Settings**

### Estructura de rutas propuesta (App Router)

```txt
app/
  (app)/
    portfolio/page.tsx
    trade/page.tsx                 # default: Swap
    trade/bridge/page.tsx
    trade/ramp/page.tsx            # On/Off-ramp
    earn/page.tsx
    activity/page.tsx
    settings/page.tsx
  (auth)/
    login/page.tsx
    setup/page.tsx
```

### Trade: segmented control

- Dentro de Trade: `Swap | Bridge | On/Off-ramp`.
- El segmento define form y riesgos:
  - **Swap:** slippage, route, price impact.
  - **Bridge:** network origin/destination, ETA, bridge risk.
  - **On/Off-ramp:** fiat rails, KYC/compliance, tiempos y comisiones.

---

## B) Tabla Issue → Fix → Prioridad → Archivo

| Issue | Fix recomendado | Prioridad | Archivo |
|---|---|---|---|
| Navegación centrada en “dashboard/admin”, sin IA orientada a tareas financieras. | Introducir shell `(app)` con bottom tabs y top summary contextual. | P0 | `app/layout.tsx`, `app/dashboard/page.tsx` |
| Login sin mensajes de error inline/estado loading y sin fallback de recuperación. | Añadir estados `idle/loading/error`, copy de error específico y acción “Necesito ayuda”. | P0 | `app/login/page.tsx` |
| Dashboard mezcla “wallet + how it works” en una sola pantalla, sin jerarquía tipo Portfolio/Trade. | Separar en Portfolio (valor/alloc/performance) y CTA primarios (`Deposit`, `Trade`, `Withdraw`). | P0 | `app/dashboard/page.tsx` |
| Falta total de fee breakdown/slippage/network/ETA antes de una operación. | Crear componentes `FeeBreakdown`, `NetworkBadge`, `ConfirmSheet` y bloque obligatorio de trust cues. | P0 | `app/components/*` (nuevo), `app/trade/*` (nuevo) |
| No hay Activity feed ni receipts. | Crear `ActivityItem` + `ReceiptView` y pantalla `/activity` con filtros (`All`, `Deposits`, `Bridge`, `Earn`, `Withdraw`). | P1 | `app/activity/page.tsx` (nuevo), `app/components/ActivityItem.tsx` (nuevo) |
| Microinteracción de valor en `PositionCard` con actualización cada 10ms puede parecer “casino-like” y generar ruido. | Bajar frecuencia visual, suavizar con `requestAnimationFrame` y delta threshold; agregar toggle “Live”. | P1 | `app/components/PositionCard.tsx` |
| Colores y jerarquía visual orientados a marketing, no a semántica financiera. | Introducir tokens semánticos (`success/warning/risk/info/surface`) + escalas neutrales. | P1 | `app/globals.css` o `app/design/tokens.css` (nuevo) |
| Ausencia de estados `loading/empty/error/success` sistemáticos por pantalla. | Definir wrappers reutilizables + skeletons. | P1 | `app/components/Skeleton.tsx` (nuevo), páginas `(app)/*` |
| Admin y app de cliente comparten lenguaje visual sin separación de contexto. | Aplicar layout distinto para admin (side nav + data table) y cliente (task-first mobile shell). | P2 | `app/admin/page.tsx`, `app/layout.tsx` |
| Accesibilidad sin guía AA (focus, contraste, teclado) formalizada. | Implementar checklist AA y utilidades `focus-visible`, roles y labels consistentes. | P0 | `app/globals.css`, todos los componentes nuevos |

---

## 3) Rediseño propuesto (pantalla por pantalla)

## Portfolio

**Objetivo:** snapshot confiable de patrimonio + acciones rápidas.

### Layout
1. Header compacto: total balance, 24h change, selector de currency.
2. Tarjetas KPI: Net worth, Available to trade, Earned yield.
3. Lista de assets (`AssetRow`) con sparkline opcional.
4. CTA sticky inferior: `Deposit`, `Trade`, `Withdraw`.

### Estados
- **Loading:** skeleton para header, KPIs y lista.
- **Empty:** “Aún no tienes activos” + CTA `Depositar fondos`.
- **Error:** banner “No pudimos actualizar tu portfolio” + retry.
- **Success:** data con timestamp `Updated 12:31`.

## Trade / Bridge

**Objetivo:** completar operación con máxima claridad de costos/riesgos.

### Layout
1. Segmented control: Swap | Bridge | On/Off-ramp.
2. Form principal:
   - `AmountInput` origen/destino
   - selector de red/token
   - switch de modo (`Exact in`/`Exact out`)
3. Bloque “Estimation”: rate, expected receive, price impact.
4. `FeeBreakdown`: protocol fee, network fee, bridge fee, total.
5. Trust cues obligatorios:
   - Slippage
   - Network
   - ETA
   - Riesgo de bridge
6. CTA `Review bridge` abre `ConfirmSheet`.

### Estados
- **Loading quote:** skeleton dentro del bloque estimation.
- **No route:** empty/error “No route found” + ajustar monto/red.
- **Success:** confirm + receipt descargable.

## Earn

**Objetivo:** APY claro y riesgo explícito.

- Pool cards: APY bruto/neto, lock period, TVL, riesgo.
- Disclaimer persistente (no garantizado, smart contract/bridge risk).
- CTA: `Start earning` → confirmación con resumen de fees + riesgos.

## Activity

**Objetivo:** trazabilidad y confianza post-transacción.

- Lista cronológica (`ActivityItem`) con estado (`Pending`, `Completed`, `Failed`).
- Filtros por tipo y red.
- Cada item abre `ReceiptView` con tx hash + explorer link + fee total.

## Settings

- Wallets conectadas, moneda preferida, seguridad (2FA, sesiones), soporte.
- Controles de privacidad y notificaciones.

---

## C) Tokens + specs de componentes

## Tokens (v1)

### Typography
- `font.family.sans`: Inter, system fallback.
- `font.size`: 12/14/16/18/20/24/32.
- `font.weight`: 400/500/600/700.
- `line.height`: 1.2 / 1.4 / 1.6.

### Spacing (4/8 grid)
- `space`: 4, 8, 12, 16, 24, 32, 40, 48.

### Radius
- `radius.sm`: 8
- `radius.md`: 12
- `radius.lg`: 16
- `radius.xl`: 24
- `radius.pill`: 999

### Elevation
- `shadow.1`: card base
- `shadow.2`: hover/raised
- `shadow.3`: modal/bottom sheet

### Semantic color
- `bg.base`, `bg.elevated`, `bg.subtle`
- `text.primary`, `text.secondary`, `text.muted`
- `accent.brand`
- `status.success`, `status.warning`, `status.error`, `status.info`
- `risk.low`, `risk.medium`, `risk.high`

### Motion
- `duration.fast`: 120ms
- `duration.base`: 200ms
- `duration.slow`: 320ms
- `easing.standard`: cubic-bezier(.2,.8,.2,1)

## Componentes reutilizables

1. **AmountInput**
   - Campo numérico + selector asset + botón `MAX`.
   - Validaciones: balance insuficiente, mínimo de red.
2. **FeeBreakdown**
   - Tabla de fees con total resaltado y tooltip por línea.
3. **NetworkBadge**
   - Muestra red + estado (`congested/normal`) + icono.
4. **ConfirmSheet** (bottom sheet)
   - Resumen final, warnings y CTA final `Confirm`.
5. **Stepper**
   - `Quote → Review → Submitted → Completed`.
6. **Skeleton**
   - Variantes para row, card, text.
7. **EmptyState**
   - Icon + título + descripción + CTA.
8. **AssetRow**
   - Asset icon/symbol, balance, fiat value, change.
9. **ActivityItem**
   - Tipo, monto, fecha, estado, red.
10. **ReceiptView**
   - Hash, fees, network, timestamps, export/share.

## Accesibilidad AA (no negociable)

- `:focus-visible` consistente en botones/inputs/links.
- Contraste mínimo AA en texto y badges de estado.
- Navegación por teclado para tabs, segmented control, sheets.
- `aria-live="polite"` para updates de quote.
- Labels descriptivos + mensajes de error asociados por `aria-describedby`.

---

## Código ejemplo (React)

> Nota: snippets pensados para Next.js App Router + CSS modules/Tailwind-neutral.

### 1) Screen ejemplo — Portfolio

```tsx
// app/(app)/portfolio/page.tsx
import { AssetRow } from "@/app/components/AssetRow";

const assets = [
  { symbol: "USDC", balance: "3,240.55", fiat: "$3,240.55", change24h: "+0.00%" },
  { symbol: "LYBI", balance: "1,245.129", fiat: "$12,820.11", change24h: "+0.21%" },
];

export default function PortfolioPage() {
  return (
    <main className="screen">
      <header className="screen-header">
        <p className="eyebrow">Portfolio value</p>
        <h1>$16,060.66</h1>
        <p className="muted">+1.24% (24h) · Updated 12:31</p>
      </header>

      <section className="kpi-grid">
        <article className="card"><p>Available</p><h3>$4,100.00</h3></article>
        <article className="card"><p>In Earn</p><h3>$9,780.20</h3></article>
        <article className="card"><p>Total fees (30d)</p><h3>$37.11</h3></article>
      </section>

      <section className="card">
        <h2>Assets</h2>
        {assets.map((asset) => <AssetRow key={asset.symbol} {...asset} />)}
      </section>

      <footer className="sticky-cta-row">
        <button className="btn btn-secondary">Deposit</button>
        <button className="btn btn-primary">Trade</button>
        <button className="btn btn-secondary">Withdraw</button>
      </footer>
    </main>
  );
}
```

### 2) Screen ejemplo — Trade / Bridge

```tsx
// app/(app)/trade/bridge/page.tsx
import { AmountInput } from "@/app/components/AmountInput";
import { FeeBreakdown } from "@/app/components/FeeBreakdown";
import { ConfirmSheet } from "@/app/components/ConfirmSheet";
import { useState } from "react";

export default function BridgePage() {
  const [open, setOpen] = useState(false);

  return (
    <main className="screen">
      <header className="screen-header">
        <h1>Bridge</h1>
        <p className="muted">Move assets between networks with clear fees.</p>
      </header>

      <div className="segmented-control" role="tablist" aria-label="Trade modes">
        <button role="tab" aria-selected={false}>Swap</button>
        <button role="tab" aria-selected={true}>Bridge</button>
        <button role="tab" aria-selected={false}>On/Off-ramp</button>
      </div>

      <section className="card">
        <AmountInput label="You send" asset="USDC" balance="4,100.00" />
        <AmountInput label="You receive" asset="USDC" readOnly balance="--" />

        <div className="meta-grid">
          <p>Network: Polygon → Cardano</p>
          <p>ETA: ~4-12 min</p>
          <p>Slippage tolerance: 0.5%</p>
          <p>Bridge risk: Smart contract + network finality</p>
        </div>

        <FeeBreakdown
          rows={[
            { label: "Protocol fee", value: "$1.25" },
            { label: "Network fee", value: "$0.89" },
            { label: "Bridge fee", value: "$2.10" },
          ]}
          total="$4.24"
        />

        <button className="btn btn-primary btn-full" onClick={() => setOpen(true)}>
          Review bridge
        </button>
      </section>

      <ConfirmSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Confirm bridge"
        confirmLabel="Confirm and bridge"
        warnings={[
          "Bridge transactions can’t be reversed once submitted.",
          "Final amount may vary within your slippage tolerance.",
        ]}
      />
    </main>
  );
}
```

### 3) Componente — AmountInput

```tsx
// app/components/AmountInput.tsx
type Props = {
  label: string;
  asset: string;
  balance: string;
  readOnly?: boolean;
};

export function AmountInput({ label, asset, balance, readOnly }: Props) {
  return (
    <label className="amount-input">
      <span>{label}</span>
      <div className="amount-input__row">
        <input
          inputMode="decimal"
          placeholder="0.00"
          readOnly={readOnly}
          aria-label={`${label} amount`}
        />
        <button type="button" className="asset-pill" aria-label={`Selected asset ${asset}`}>
          {asset}
        </button>
      </div>
      <span className="muted">Balance: {balance} {asset}</span>
    </label>
  );
}
```

### 4) Componente — FeeBreakdown

```tsx
// app/components/FeeBreakdown.tsx
type FeeRow = { label: string; value: string };

export function FeeBreakdown({ rows, total }: { rows: FeeRow[]; total: string }) {
  return (
    <section className="fee-breakdown" aria-label="Fee breakdown">
      <h3>Estimated fees</h3>
      <ul>
        {rows.map((row) => (
          <li key={row.label}>
            <span>{row.label}</span>
            <span>{row.value}</span>
          </li>
        ))}
      </ul>
      <div className="fee-breakdown__total">
        <strong>Total</strong>
        <strong>{total}</strong>
      </div>
    </section>
  );
}
```

### 5) Componente — ConfirmSheet

```tsx
// app/components/ConfirmSheet.tsx
type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  confirmLabel: string;
  warnings: string[];
};

export function ConfirmSheet({ open, onClose, title, confirmLabel, warnings }: Props) {
  if (!open) return null;

  return (
    <div className="sheet-backdrop" role="presentation" onClick={onClose}>
      <section
        className="confirm-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h3>{title}</h3>
        <ul>
          {warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
        <div className="sheet-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary">{confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}
```

### 6) Componente — ActivityItem

```tsx
// app/components/ActivityItem.tsx
type Props = {
  type: "deposit" | "bridge" | "swap" | "earn" | "withdraw";
  asset: string;
  amount: string;
  date: string;
  status: "pending" | "completed" | "failed";
  network: string;
};

export function ActivityItem({ type, asset, amount, date, status, network }: Props) {
  return (
    <article className="activity-item" role="button" tabIndex={0} aria-label={`${type} ${amount} ${asset}`}>
      <div>
        <p className="activity-item__title">{type.toUpperCase()} · {asset}</p>
        <p className="muted">{date} · {network}</p>
      </div>
      <div style={{ textAlign: "right" }}>
        <p>{amount}</p>
        <span className={`status status--${status}`}>{status}</span>
      </div>
    </article>
  );
}
```

---

## Copy UX (botones, errores, confirmaciones, disclaimers)

### Botones
- `Connect wallet`
- `Deposit funds`
- `Review bridge`
- `Confirm and bridge`
- `Start earning`
- `Withdraw`

### Errores
- `Insufficient balance for this amount + network fee.`
- `No route available right now. Try a lower amount or different network.`
- `Quote expired. Refreshing price...`
- `Transaction failed on destination network. Funds remain on source network.`

### Confirmaciones
- `Bridge submitted. We’ll notify you when funds arrive.`
- `Swap completed successfully.`
- `Withdrawal request received. Processing time: up to 1 business day.`

### Disclaimers (Yield)
- `Yield is variable and not guaranteed. Past performance does not predict future returns.`
- `Smart contract, bridge, and market risks may affect principal.`

### Disclaimers (Slippage)
- `Final execution price can vary within your slippage tolerance.`
- `If market moves beyond tolerance, the transaction will fail and only network fees may apply.`

---

## D) Plan de implementación por sprints (3 sprints)

## Sprint 1 (P0) — 1 día (quick wins)

1. Crear arquitectura de navegación base (bottom tabs + trade segmented shell).
2. Extraer tokens base (tipografía, spacing, color semántico, focus-visible).
3. Implementar `AmountInput`, `FeeBreakdown`, `ConfirmSheet`, `NetworkBadge`.
4. Agregar trust cues mínimos obligatorios en Trade/Bridge.
5. Mejorar login con errores inline y estado loading.

**Archivos a tocar/crear (exactos):**
- `app/layout.tsx`
- `app/globals.css`
- `app/login/page.tsx`
- `app/(app)/portfolio/page.tsx` (nuevo)
- `app/(app)/trade/page.tsx` (nuevo)
- `app/(app)/trade/bridge/page.tsx` (nuevo)
- `app/components/AmountInput.tsx` (nuevo)
- `app/components/FeeBreakdown.tsx` (nuevo)
- `app/components/ConfirmSheet.tsx` (nuevo)
- `app/components/NetworkBadge.tsx` (nuevo)

## Sprint 2 (P1) — 1 semana

1. Lanzar `Activity` con filtros + `ActivityItem` + `ReceiptView`.
2. Lanzar `Earn` con APY/riesgo/disclaimers persistentes.
3. Introducir estados loading/empty/error/success homogéneos (`Skeleton`, `EmptyState`).
4. Ajustar microinteracciones de `PositionCard` para menor ruido y mayor confianza.

**Archivos a tocar/crear (exactos):**
- `app/components/PositionCard.tsx`
- `app/(app)/activity/page.tsx` (nuevo)
- `app/(app)/earn/page.tsx` (nuevo)
- `app/components/ActivityItem.tsx` (nuevo)
- `app/components/ReceiptView.tsx` (nuevo)
- `app/components/Skeleton.tsx` (nuevo)
- `app/components/EmptyState.tsx` (nuevo)

## Sprint 3 (P2) — 3 semanas

1. Sistema de diseño completo documentado (tokens + specs + dark mode opcional).
2. Refactor visual completo de admin para separar contexto B2B interno.
3. Instrumentación UX (funnel analytics + drop-off en quote/confirm).
4. QA de accesibilidad AA y performance UX (CLS/INP + perceived latency).

**Archivos a tocar/crear (exactos):**
- `docs/design-system.md` (nuevo)
- `app/admin/page.tsx`
- `app/components/*` (refactor por tokenización)
- `app/globals.css` o `app/design/tokens.css`

---

## Lista de PRs sugeridas

### PR #1 — P0 quick wins (1 día)
- **Título sugerido:** `feat(ui): introduce task-first navigation and trust cues for trade/bridge`
- **Incluye:** shell de navegación, componentes trust cues, login UX fixes.

### PR #2 — P1 core product UX (1 semana)
- **Título sugerido:** `feat(product): add activity timeline, receipts, and earn risk disclosure`
- **Incluye:** Activity + Receipt + Earn + estados globales.

### PR #3 — P2 hardening (3 semanas)
- **Título sugerido:** `refactor(design-system): semantic tokens, accessibility AA, and admin/client visual split`
- **Incluye:** design system integral, AA audit, mejoras de consistencia cross-app.

