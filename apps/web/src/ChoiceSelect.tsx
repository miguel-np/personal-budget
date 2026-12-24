import { useId, useRef, useState } from 'react';
import { InterfaceIcon } from './InterfaceIcon.js';
import { SearchField } from './SearchField.js';

export function matchesChoice(name: string, query: string) {
  const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return normalize(name).includes(normalize(query.trim()));
}

export function ChoiceSelect({ label, options, value, onChange, icon, describedBy, disabled }: {
  label: string;
  options: readonly { id: string; name: string; disabled?: boolean }[];
  value: string;
  onChange: (id: string) => void;
  icon: '/accounts' | '/budgets';
  describedBy?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const matches = options.filter(option => matchesChoice(option.name, query));
  const title = 'Buscar ' + label.toLowerCase();
  return <div className="field-label choice-field">
    <label htmlFor={id}>{label}</label>
    <div>
      <select id={id} disabled={disabled} aria-describedby={describedBy} value={value}
        onChange={event => onChange(event.currentTarget.value)}>
        {options.map(option => <option key={option.id} value={option.id} disabled={option.disabled}>{option.name}</option>)}
      </select>
      {options.length > 1 && <button className="choice-open" type="button" aria-label={title} aria-haspopup="dialog"
        disabled={disabled} onClick={() => { dialog.current?.showModal(); search.current?.focus(); }}>
        <InterfaceIcon name="search" />
      </button>}
    </div>
    <dialog className="choice-dialog" ref={dialog} aria-label={title} onClose={() => setQuery('')}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' && event.target === search.current) {
          event.preventDefault();
          dialog.current?.querySelector<HTMLButtonElement>('.choice-results button:enabled')?.click();
        }
      }}>
      <header><SearchField label={title} value={query} onChange={setQuery} inputRef={search} placeholder="Escribe un nombre" />
        <button type="button" aria-label="Cerrar búsqueda" onClick={() => dialog.current?.close()}><InterfaceIcon name="close" /></button>
      </header>
      <div className="choice-results">
        {!matches.length && <p role="status">No hay coincidencias.</p>}
        {matches.map(option => <button key={option.id} disabled={disabled || option.disabled} type="button"
          aria-pressed={option.id === value} onClick={() => { onChange(option.id); dialog.current?.close(); }}>
          <InterfaceIcon name={icon} />{option.name}{option.id === value && <InterfaceIcon name="check" />}
        </button>)}
      </div>
    </dialog>
  </div>;
}
