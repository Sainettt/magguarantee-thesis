'use client';

// The search field of the carrier lists «Wyjazdy» and «Wnioski» (docs/14
// §27.6, §27.7.2): `Input type="search"` with a 16 px `Search` icon, the
// placeholder is the honest list of what the api searches, and the same text
// names the field (there is no visible label in a filter row, §26.9). Esc
// in a non-empty field empties it (the §25.5 rule; an empty field lets Esc
// through).

import { Search } from 'lucide-react';
import type { KeyboardEvent } from 'react';

import { Input } from '@/components/ui/Input';
import { cn } from '@/lib/utils';

export interface ListSearchInputProps {
  id: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  className?: string;
}

export function ListSearchInput({ id, value, onChange, placeholder, className }: ListSearchInputProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && value !== '') {
      e.preventDefault();
      e.stopPropagation();
      onChange('');
    }
  };
  return (
    <div className={cn('relative w-full sm:w-72', className)}>
      <Search
        size={16}
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-sub"
      />
      <Input
        id={id}
        type="search"
        className="pl-9"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
      />
    </div>
  );
}
