import { useId, type RefObject } from 'react';
import { InterfaceIcon } from './InterfaceIcon.js';

export function SearchField({ label, inputRef, placeholder, value, onChange }: {
  label: string;
  inputRef: RefObject<HTMLInputElement | null>;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return <div className="field-label search-field">
    <label htmlFor={id}>{label}</label>
    <span className="query-input">
      <InterfaceIcon name="search" />
      <input id={id} ref={inputRef} type="search" placeholder={placeholder} value={value}
        onChange={event => onChange(event.currentTarget.value)} />
      {value && <button className="query-clear" aria-label="Borrar búsqueda" type="button"
        onClick={() => { onChange(''); inputRef.current?.focus(); }}><InterfaceIcon name="close" /></button>}
    </span>
  </div>;
}
