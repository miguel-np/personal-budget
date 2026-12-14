import { useId, type ReactNode } from 'react';
import './external-send-preview.css';

export function ExternalSendPreview({
  destination, purpose, text, additionalData, localOnly, caution, children,
}: {
  destination: string;
  purpose: string;
  text: string;
  additionalData: string;
  localOnly: string;
  caution: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="external-send-preview" aria-labelledby={titleId}>
      <h3 id={titleId}>Antes de enviar a {destination}</h3>
      <dl>
        <dt>Para qué</dt><dd>{purpose}</dd>
        <dt>Texto que se enviará</dt>
        <dd className="external-send-preview__text">{text.trim() || 'Todavía no has escrito nada.'}</dd>
        <dt>Qué más puede salir</dt><dd>{additionalData}</dd>
        <dt>Qué no se adjunta</dt><dd>{localOnly}</dd>
      </dl>
      <p className="section-footnote">{caution}</p>
      {children}
    </section>
  );
}
