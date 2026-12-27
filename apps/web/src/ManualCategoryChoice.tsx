import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChoiceSelect, matchesChoice } from './ChoiceSelect.js';
import { InterfaceIcon } from './InterfaceIcon.js';
import { SearchField } from './SearchField.js';
import { manualCategoryChoices, readManualCategoryPreference, saveManualCategoryPreference } from './manual-category-preference.js';
import type { MovementCategory } from './movement-types.js';
import './manual-category-choice.css';

interface FrequentCategoryDialogProps {
  categories: readonly MovementCategory[];
  initialIds: readonly string[];
  disabled: boolean;
  onSave: (ids: readonly string[]) => boolean;
  onClose: () => void;
}

function FrequentCategoryDialog({ categories, initialIds, disabled, onSave, onClose }: FrequentCategoryDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [draftIds, setDraftIds] = useState(() => categories.filter(category => initialIds.includes(category.id)).map(category => category.id));
  const [saveError, setSaveError] = useState(false);
  const matches = categories.filter(category => matchesChoice(category.name, query));
  const availableIds = new Set(categories.map(category => category.id));
  const selectedIds = new Set(draftIds.filter(id => availableIds.has(id)));
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    search.current?.focus();
  }, []);
  function toggle(id: string, checked: boolean) {
    setDraftIds(previous => checked ? (previous.includes(id) ? previous : [...previous, id]) : previous.filter(item => item !== id));
    setSaveError(false);
  }
  function save() {
    // Drop unavailable IDs only when the user explicitly saves a new choice.
    const availableIds = categories.filter(category => selectedIds.has(category.id)).map(category => category.id);
    if (onSave(availableIds)) dialog.current?.close();
    else setSaveError(true);
  }

  return <dialog className="choice-dialog manual-category-dialog" ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onClose={onClose} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) event.preventDefault();
    }}>
    <header>
      <div>
        <h3 id={titleId}>Categorías frecuentes</h3>
        <p id={descriptionId}>Marca las que quieres tener a mano al registrar. Solo se recuerda en este navegador para este presupuesto.</p>
      </div>
      <button type="button" aria-label="Cerrar configuración" onClick={() => dialog.current?.close()}><InterfaceIcon name="close" /></button>
    </header>
    <div className="manual-category-search">
      <SearchField label="Buscar categorías" placeholder="Escribe un nombre" inputRef={search} value={query} onChange={setQuery} />
      <p role="status">{selectedIds.size === 0 ? 'Sin selección: se mostrarán todas.' : selectedIds.size + ' categorías marcadas'}</p>
    </div>
    <div className="choice-results manual-category-options">
      {matches.length === 0 ? <p role="status">No hay coincidencias.</p> : null}
      {matches.map(category => <label key={category.id} className="check-field manual-category-option">
        <input type="checkbox" checked={selectedIds.has(category.id)} disabled={disabled}
          onChange={event => toggle(category.id, event.currentTarget.checked)} />
        <span>{category.name}</span>
      </label>)}
    </div>
    <div className="manual-category-dialog-actions">
      {saveError ? <p className="form-alert error" role="alert">No se pudo guardar la preferencia. Se muestran todas las categorías.</p> : null}
      <div className="button-row">
        <button type="button" className="button secondary" disabled={disabled || selectedIds.size === 0}
          onClick={() => { setDraftIds([]); setSaveError(false); }}>Restablecer todas</button>
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Cancelar</button>
        <button type="button" className="button primary" disabled={disabled} onClick={save}>Guardar categorías frecuentes</button>
      </div>
    </div>
  </dialog>;
}

interface ManualCategoryChoiceProps {
  categories: readonly MovementCategory[];
  budgetKey: string;
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}

const browserStorage = () => window.localStorage;

export function ManualCategoryChoice({ categories, budgetKey, value, disabled, onChange }: ManualCategoryChoiceProps) {
  const descriptionId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [preference, setPreference] = useState(() => readManualCategoryPreference(budgetKey, browserStorage));
  const [showAll, setShowAll] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const { options, frequentCount, canShorten } = manualCategoryChoices(categories, preference.categoryIds, value, showAll);
  function save(ids: readonly string[]) {
    const saved = saveManualCategoryPreference(budgetKey, ids, browserStorage);
    setPreference(saved ? { categoryIds: ids, unavailable: false } : { categoryIds: [], unavailable: true });
    setShowAll(!saved);
    setWriteFailed(!saved);
    return saved;
  }
  function close() {
    setConfiguring(false);
    opener.current?.focus();
  }
  const description = writeFailed ? 'No se pudo guardar la preferencia. Se muestran todas las categorías.'
    : preference.unavailable ? 'No se pudo leer la preferencia. Se muestran todas las categorías.'
    : canShorten && !showAll ? 'Mostrando tus ' + frequentCount + ' categorías frecuentes y la selección actual.' : 'Todas las categorías disponibles.';
  return <div className="manual-category-choice">
    <ChoiceSelect label="Categoría" icon="/budgets" value={value} disabled={disabled} describedBy={descriptionId}
      options={[{ id: '', name: 'Sin categoría' }, ...options]} onChange={onChange} />
    <p id={descriptionId} role="status" className={!preference.unavailable && !canShorten ? 'sr-only' : undefined}>{description}</p>
    <div className="manual-category-actions">
      {canShorten ? <button type="button" className="button small secondary" disabled={disabled} onClick={() => setShowAll(previous => !previous)}>
        {showAll ? 'Ver categorías frecuentes' : 'Mostrar todas las categorías'}
      </button> : null}
      <button ref={opener} type="button" className="button small secondary" aria-haspopup="dialog"
        disabled={disabled} onClick={() => setConfiguring(true)}>Configurar categorías frecuentes</button>
    </div>
    {configuring ? <FrequentCategoryDialog categories={categories} initialIds={preference.categoryIds} disabled={disabled} onSave={save} onClose={close} /> : null}
  </div>;
}
