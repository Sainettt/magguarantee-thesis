'use client';

// <GpsDeviceCombobox> — the GPS device number of the vehicle form (docs/14
// §20.9.3, amending §13.3 п. 4; docs/31 §3 п. 19, stage 11).
//
// A FREE-TEXT input (`font-mono`) with a suggestion list from the registry
// «Urządzenia GPS»: the form value is the device NUMBER, the api decides the
// link (`gpsDeviceNumber`). The list (`lib/gps/deviceInput.ts`
// `buildGpsSuggestions`):
//   • the vehicle's current device, marked with `Check` (edit);
//   • «Wolne urządzenia» — `wolny` devices matching the text, with their note;
//   • the exact match that cannot be linked (`uzywany` elsewhere / `serwis`) —
//     a DISABLED item with its status badge and the reason;
//   • «＋ Dodaj nowe: „{number}”» — when no device has exactly this number.
//
// Built on <Popover> + <Command> (cmdk) like <MultiSelect>, but the text input
// stays IN the form (it is the value, not a filter of the list), so the cmdk
// root wraps both: arrow keys typed in the input bubble to cmdk, which moves
// the active option; the input carries the ARIA 1.2 combobox wiring itself
// (`aria-expanded` / `aria-controls` / `aria-activedescendant` from cmdk's
// selected item) because cmdk's own `<Command.Input>` hard-codes
// `aria-expanded="true"` and its own id/label. Focus never leaves the input:
// the list swallows `mousedown`, the chevron is `tabIndex={-1}` (the keyboard
// opens the list with ↓ / Alt+↓, APG combobox pattern). Home / End / Enter of
// a closed list keep their native text-field meaning (cmdk would capture them).
//
// Stage 13 / 17 (docs/14, note after §20.9.4) — the device ID «ID urządzenia».
// Every device item has a second line `text-xs text-text-sub truncate`: «ID:
// {gpsId}» (value `font-mono`) and the note joined by « · »; no ID → the note
// only (never «ID: —»); the disabled `uzywany` / `serwis` item too. The second
// line sits INSIDE the cmdk item, so it is part of the option's accessible
// name. The lookup matches the ID as well; picking an item ALWAYS puts its
// NUMBER in the field. A text that is exactly another device's ID gets no
// «Dodaj nowe» — the form shows the blocking `gpsId` conflict instead
// (`lib/gps/deviceInput.ts`).
//
// The status line and the conflict error under the field are NOT here — the
// form renders them (`GpsDeviceFieldStatus`), because the conflict blocks the
// form's submit.
//
// A failed registry lookup ends the wait: the list says the registry could not
// be checked (instead of spinning) and saving stays possible — the api checks
// the number on save.

import { AlertCircle, Check, ChevronDown, Loader2, PlusCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useCommandState } from 'cmdk';
import { GPS_DEVICE_NUMBER_MAX, formatVehicleLabel } from '@magguarantee/shared';

import { GpsDeviceIdText } from '@/components/gps/GpsDeviceIdText';
import { GpsDeviceStatusBadge } from '@/components/gps/GpsDeviceStatusBadge';
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/Popover';
import { buildGpsSuggestions, type GpsCurrentDevice } from '@/lib/gps/deviceInput';
import { useGpsDeviceLookup } from '@/lib/hooks/useGpsDevices';
import { cn } from '@/lib/utils';

export interface GpsDeviceComboboxProps {
  id: string;
  /** The device number (the form value). */
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** The vehicle's device now (edit) — marked ✓, never offered as «new». */
  current: GpsCurrentDevice | null;
  /** The edited vehicle; `null` on create. */
  vehicleId: string | null;
  /** The visible label text — the accessible name of the list. */
  label: string;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
}

const INPUT =
  'flex h-10 w-full rounded-[10px] bg-input pl-3.5 pr-11 py-2 text-[14px] font-mono text-text ' +
  'border border-border placeholder:text-text-sub transition-colors outline-none ' +
  'focus:border-brand focus:ring-[3px] focus:ring-brand/15 dark:focus:ring-brand/25 ' +
  'disabled:cursor-not-allowed disabled:opacity-60 ' +
  'aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger/15';

export const GpsDeviceCombobox = forwardRef<HTMLInputElement, GpsDeviceComboboxProps>(
  function GpsDeviceCombobox(props, ref) {
    return (
      // `shouldFilter={false}` — the api filters (`q`); cmdk only drives the
      // keyboard and the active option. The root is a plain block here (the
      // list portals out), so it must not clip the input's focus ring.
      <Command
        shouldFilter={false}
        loop
        label={props.label}
        className="h-auto overflow-visible rounded-none bg-transparent"
      >
        <ComboboxBody {...props} forwardedRef={ref} />
      </Command>
    );
  },
);

function ComboboxBody({
  id,
  value,
  onChange,
  onBlur,
  current,
  vehicleId,
  label,
  invalid,
  describedBy,
  disabled,
  forwardedRef,
}: GpsDeviceComboboxProps & { forwardedRef: React.ForwardedRef<HTMLInputElement> }) {
  const t = useTranslations('vehicles.gpsDevice');
  const [open, setOpen] = useState(false);
  const [listId, setListId] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(forwardedRef, () => inputRef.current as HTMLInputElement, []);

  // The active option, for `aria-activedescendant` (cmdk keeps it in its store).
  const activeId = useCommandState((s) => s.selectedItemId);

  const lookup = useGpsDeviceLookup(value, { enabled: open && !disabled });
  const suggestions = buildGpsSuggestions({ input: value, current, vehicleId, lookup });
  const hasItems =
    suggestions.current !== null ||
    suggestions.free.length > 0 ||
    suggestions.blocked !== null ||
    suggestions.addNew !== null;
  const lookupFailed = lookup.isError && !lookup.isFetching;

  const listRef = useCallback((node: HTMLDivElement | null) => {
    setListId((prev) => (node?.id && node.id !== prev ? node.id : prev));
  }, []);

  const pick = (number: string) => {
    onChange(number);
    setOpen(false);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    // Native text-field keys while the list is closed (cmdk would take them:
    // Home / End jump the active option, Enter is swallowed).
    if (!open && (e.key === 'Home' || e.key === 'End' || e.key === 'Enter')) {
      e.stopPropagation();
      return;
    }
    // Text editing keys never move the active option.
    if (e.key === 'Home' || e.key === 'End') e.stopPropagation();
  };

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverAnchor>
        <div className="relative">
          <input
            ref={inputRef}
            id={id}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open ? activeId : undefined}
            aria-autocomplete="list"
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={GPS_DEVICE_NUMBER_MAX}
            disabled={disabled}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setOpen(true);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => {
              setOpen(false);
              onBlur?.();
            }}
            className={INPUT}
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('openList')}
            disabled={disabled}
            // Keep the focus in the input (the list follows it).
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setOpen((o) => !o);
              inputRef.current?.focus();
            }}
            className="absolute inset-y-0 right-0 inline-flex w-10 items-center justify-center rounded-r-[10px] text-text-sub hover:text-text disabled:cursor-not-allowed"
          >
            <ChevronDown
              size={16}
              aria-hidden
              className={cn('transition-transform', open && 'rotate-180')}
            />
          </button>
        </div>
      </PopoverAnchor>

      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] p-0">
        <CommandList
          ref={listRef}
          label={label}
          // Clicking an option must not blur the input (that would close the list).
          // The group heading recipe is the `CommandGroup` default (docs/14 §26.2).
          onMouseDown={(e) => e.preventDefault()}
        >
          {lookupFailed ? (
            <div className="flex items-start gap-2 px-3 py-3 text-sm text-text-sub">
              <AlertCircle
                size={14}
                aria-hidden
                className="mt-0.5 shrink-0 text-warning-dark dark:text-warning"
              />
              <span>{t('lookupError')}</span>
            </div>
          ) : !hasItems ? (
            <div className="flex items-center justify-center gap-2 py-6 text-center text-sm text-text-sub">
              {lookup.isFetching || !lookup.settled ? (
                <>
                  <Loader2 size={14} className="animate-spin" aria-hidden />
                  {t('searching')}
                </>
              ) : (
                t('noFree')
              )}
            </div>
          ) : null}

          {suggestions.current ? (
            <CommandGroup>
              <CommandItem
                value={`current:${suggestions.current.id}`}
                onSelect={() => pick(suggestions.current?.number ?? '')}
              >
                <Check size={14} aria-hidden className="shrink-0 text-brand" />
                <DeviceText
                  number={suggestions.current.number}
                  gpsId={suggestions.current.gpsId ?? null}
                  notes={null}
                >
                  <span className="sr-only">{` — ${t('current')}`}</span>
                </DeviceText>
              </CommandItem>
            </CommandGroup>
          ) : null}

          {suggestions.free.length > 0 ? (
            <CommandGroup heading={t('freeGroup')}>
              {suggestions.free.map((d) => (
                <CommandItem key={d.id} value={`free:${d.id}`} onSelect={() => pick(d.number)}>
                  <span className="w-3.5 shrink-0" aria-hidden />
                  <DeviceText number={d.number} gpsId={d.gpsId} notes={d.notes} />
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}

          {suggestions.blocked ? (
            <>
              {suggestions.current || suggestions.free.length > 0 ? <CommandSeparator /> : null}
              <CommandGroup>
                <CommandItem value={`blocked:${suggestions.blocked.id}`} disabled>
                  <span className="w-3.5 shrink-0" aria-hidden />
                  <DeviceText
                    number={suggestions.blocked.number}
                    gpsId={suggestions.blocked.gpsId}
                    notes={suggestions.blocked.notes}
                  >
                    <GpsDeviceStatusBadge status={suggestions.blocked.status} />
                    <span className="min-w-0 truncate text-xs text-text-sub">
                      (
                      {suggestions.blocked.vehicle
                        ? t('mountedIn', {
                            vehicle: formatVehicleLabel(suggestions.blocked.vehicle),
                          })
                        : t('unavailable')}
                      )
                    </span>
                  </DeviceText>
                </CommandItem>
              </CommandGroup>
            </>
          ) : null}

          {suggestions.addNew ? (
            <>
              {suggestions.current || suggestions.free.length > 0 ? <CommandSeparator /> : null}
              <CommandGroup>
                <CommandItem
                  value={`new:${suggestions.addNew}`}
                  onSelect={() => pick(suggestions.addNew ?? '')}
                >
                  <PlusCircle size={14} aria-hidden className="shrink-0 text-text-sub" />
                  <span>{t('addNew', { number: suggestions.addNew })}</span>
                </CommandItem>
              </CommandGroup>
            </>
          ) : null}
        </CommandList>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A device item's text (stage 13): line 1 — the number `font-mono` + `children`
 * (status badge, reason, sr-only marks); line 2 — «ID: {gpsId}» · note,
 * `text-xs text-text-sub truncate`, only when there is either (no «ID: —»).
 */
function DeviceText({
  number,
  gpsId,
  notes,
  children,
}: {
  number: string;
  gpsId: string | null;
  notes: string | null;
  children?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex min-w-0 items-center gap-2">
        <span className="font-mono">{number}</span>
        {children}
      </span>
      {gpsId || notes ? (
        <span className="truncate text-xs text-text-sub">
          {gpsId ? <GpsDeviceIdText gpsId={gpsId} /> : null}
          {gpsId && notes ? ' · ' : null}
          {notes}
        </span>
      ) : null}
    </span>
  );
}
