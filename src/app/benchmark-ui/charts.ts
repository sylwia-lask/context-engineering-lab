import { Component, computed, input } from '@angular/core';
import type { Marker } from './meta';

export interface ChartPoint {
  readonly x: number;
  readonly y: number;
  /** Shown in the tooltip. */
  readonly tip?: string;
}

export interface ChartSeries {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly marker: Marker;
  readonly dashed?: boolean;
  readonly points: readonly ChartPoint[];
}

export interface ChartBar {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly value: number;
  /** Text printed above the bar, e.g. "80% (12/15)". */
  readonly text: string;
  readonly tip?: string;
}

/** Round tick values from 0 to a bit above `max`. */
export function niceTicks(max: number, target = 5): number[] {
  if (!(max > 0)) {
    return [0, 1];
  }
  const rough = max / target;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((m) => m * magnitude >= rough) ?? 10) * magnitude;
  const ticks: number[] = [];
  for (let v = 0; v < max + step; v += step) {
    ticks.push(Math.round(v * 1e9) / 1e9);
    if (v >= max) {
      break;
    }
  }
  return ticks;
}

const W = 680;
const H = 320;
const M = { left: 70, right: 16, top: 14, bottom: 48 };

@Component({
  selector: 'app-line-chart',
  template: `
    <figure>
      <figcaption>{{ title() }}</figcaption>
      <ul class="legend">
        @for (s of series(); track s.id) {
          <li><i [style.background]="s.color" [class.dashed]="s.dashed"></i>{{ s.label }}</li>
        }
      </ul>
      @if (geometry(); as g) {
        <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="title()">
          @for (t of g.yTicks; track t.value) {
            <line
              [attr.x1]="m.left"
              [attr.x2]="w - m.right"
              [attr.y1]="t.y"
              [attr.y2]="t.y"
              class="grid"
            />
            <text [attr.x]="m.left - 8" [attr.y]="t.y + 4" class="tick end">{{ t.label }}</text>
          }
          @for (t of g.xTicks; track t.value) {
            <text [attr.x]="t.x" [attr.y]="h - m.bottom + 18" class="tick mid">{{ t.value }}</text>
          }
          <line
            [attr.x1]="m.left"
            [attr.x2]="m.left"
            [attr.y1]="m.top"
            [attr.y2]="h - m.bottom"
            class="axis"
          />
          <line
            [attr.x1]="m.left"
            [attr.x2]="w - m.right"
            [attr.y1]="h - m.bottom"
            [attr.y2]="h - m.bottom"
            class="axis"
          />
          <text [attr.x]="(m.left + w - m.right) / 2" [attr.y]="h - 8" class="label mid">
            {{ xLabel() }}
          </text>
          <text
            [attr.transform]="
              'translate(14 ' + (m.top + (h - m.top - m.bottom) / 2) + ') rotate(-90)'
            "
            class="label mid"
          >
            {{ yLabel() }}
          </text>
          @for (s of g.lines; track s.id) {
            <polyline
              [attr.points]="s.path"
              [attr.stroke]="s.color"
              [attr.stroke-dasharray]="s.dashed ? '6 4' : null"
              fill="none"
              stroke-width="2"
            />
            @for (p of s.points; track $index) {
              <g [attr.transform]="'translate(' + p.px + ' ' + p.py + ')'" [attr.fill]="s.color">
                <title>{{ s.label }}: {{ p.tip }}</title>
                @switch (s.marker) {
                  @case ('square') {
                    <rect x="-4" y="-4" width="8" height="8" />
                  }
                  @case ('triangle') {
                    <path d="M0 -5 L5 4 L-5 4 Z" />
                  }
                  @case ('diamond') {
                    <path d="M0 -5 L5 0 L0 5 L-5 0 Z" />
                  }
                  @case ('cross') {
                    <path d="M-4 -1.5 H-1.5 V-4 H1.5 V-1.5 H4 V1.5 H1.5 V4 H-1.5 V1.5 H-4 Z" />
                  }
                  @case ('ring') {
                    <circle r="4" fill="none" [attr.stroke]="s.color" stroke-width="2" />
                  }
                  @default {
                    <circle r="4" />
                  }
                }
              </g>
            }
          }
        </svg>
      } @else {
        <p class="empty">No data for this chart yet.</p>
      }
    </figure>
  `,
  styleUrl: './charts.scss',
})
export class LineChart {
  readonly title = input.required<string>();
  readonly xLabel = input.required<string>();
  readonly yLabel = input.required<string>();
  readonly series = input.required<readonly ChartSeries[]>();
  protected readonly w = W;
  protected readonly h = H;
  protected readonly m = M;

  protected readonly geometry = computed(() => {
    const all = this.series().flatMap((s) => s.points);
    if (all.length === 0) {
      return null;
    }
    const xMax = Math.max(...all.map((p) => p.x), 1);
    const xMin = Math.min(...all.map((p) => p.x));
    const ticks = niceTicks(Math.max(...all.map((p) => p.y)));
    const yMax = ticks[ticks.length - 1];
    const px = (x: number) =>
      xMax === xMin ? M.left : M.left + ((x - xMin) / (xMax - xMin)) * (W - M.left - M.right);
    const py = (y: number) => H - M.bottom - (y / yMax) * (H - M.top - M.bottom);
    const xTickCount = Math.min(xMax - xMin + 1, 10);
    const xStep = Math.max(1, Math.ceil((xMax - xMin + 1) / xTickCount));
    const xTicks: { value: number; x: number }[] = [];
    for (let v = xMin; v <= xMax; v += xStep) {
      xTicks.push({ value: v, x: px(v) });
    }
    return {
      yTicks: ticks.map((value) => ({ value, y: py(value), label: value.toLocaleString('en-US') })),
      xTicks,
      lines: this.series().map((s) => {
        const points = s.points.map((p) => ({
          px: px(p.x),
          py: py(p.y),
          tip: p.tip ?? `${p.x}: ${p.y}`,
        }));
        return { ...s, points, path: points.map((p) => `${p.px},${p.py}`).join(' ') };
      }),
    };
  });
}

@Component({
  selector: 'app-bar-chart',
  template: `
    <figure>
      <figcaption>{{ title() }}</figcaption>
      @if (geometry(); as g) {
        <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="title()">
          @for (t of g.yTicks; track t.value) {
            <line
              [attr.x1]="m.left"
              [attr.x2]="w - m.right"
              [attr.y1]="t.y"
              [attr.y2]="t.y"
              class="grid"
            />
            <text [attr.x]="m.left - 8" [attr.y]="t.y + 4" class="tick end">{{ t.label }}</text>
          }
          <line
            [attr.x1]="m.left"
            [attr.x2]="m.left"
            [attr.y1]="m.top"
            [attr.y2]="h - m.bottom"
            class="axis"
          />
          <line
            [attr.x1]="m.left"
            [attr.x2]="w - m.right"
            [attr.y1]="h - m.bottom"
            [attr.y2]="h - m.bottom"
            class="axis"
          />
          <text
            [attr.transform]="
              'translate(14 ' + (m.top + (h - m.top - m.bottom) / 2) + ') rotate(-90)'
            "
            class="label mid"
          >
            {{ yLabel() }}
          </text>
          @for (b of g.bars; track b.id) {
            <g>
              <title>{{ b.tip ?? b.label + ': ' + b.text }}</title>
              <rect
                [attr.x]="b.x"
                [attr.y]="b.y"
                [attr.width]="b.width"
                [attr.height]="b.height"
                [attr.fill]="b.color"
                rx="3"
              />
              <text [attr.x]="b.x + b.width / 2" [attr.y]="b.y - 6" class="tick mid strong">
                {{ b.text }}
              </text>
              <text [attr.x]="b.x + b.width / 2" [attr.y]="h - m.bottom + 18" class="tick mid">
                {{ b.short }}
              </text>
            </g>
          }
        </svg>
      } @else {
        <p class="empty">{{ emptyText() }}</p>
      }
    </figure>
  `,
  styleUrl: './charts.scss',
})
export class BarChart {
  readonly title = input.required<string>();
  readonly yLabel = input.required<string>();
  readonly bars = input.required<readonly ChartBar[]>();
  readonly emptyText = input('No data for this chart yet.');
  /** Fixes the top of the axis, e.g. 1 for a ratio. */
  readonly max = input<number | null>(null);
  protected readonly w = W;
  protected readonly h = H;
  protected readonly m = M;

  protected readonly geometry = computed(() => {
    const bars = this.bars();
    if (bars.length === 0) {
      return null;
    }
    const top = this.max() ?? Math.max(...bars.map((b) => b.value));
    const ticks = niceTicks(top, 5);
    const yMax = this.max() ?? ticks[ticks.length - 1];
    const slot = (W - M.left - M.right) / bars.length;
    const width = Math.min(72, slot * 0.6);
    const py = (y: number) => H - M.bottom - (y / (yMax || 1)) * (H - M.top - M.bottom);
    return {
      yTicks: ticks
        .filter((t) => t <= yMax)
        .map((value) => ({ value, y: py(value), label: value.toLocaleString('en-US') })),
      bars: bars.map((b, i) => ({
        ...b,
        x: M.left + slot * i + (slot - width) / 2,
        y: py(b.value),
        width,
        height: Math.max(0, H - M.bottom - py(b.value)),
        short: b.label.length > 16 ? `${b.label.slice(0, 15)}…` : b.label,
      })),
    };
  });
}
