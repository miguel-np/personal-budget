import { FeedbackMessage, LoadingState } from './AsyncStates.js';

export function ErrorNotice({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <FeedbackMessage
      tone="error"
      title={title}
      action={
        onRetry ? (
          <button className="button secondary" type="button" onClick={onRetry}>
            Reintentar
          </button>
        ) : null
      }
    >
      {message}
    </FeedbackMessage>
  );
}

export function PeriodReadState({
  accounts,
  independent,
  invalidPeriod,
  showMovements,
  dataError,
  dataLoading,
}: {
  accounts: boolean;
  independent: boolean;
  invalidPeriod: boolean;
  showMovements: boolean;
  dataError: string;
  dataLoading: boolean;
}) {
  if (accounts || independent) return null;
  return (
    <>
      {invalidPeriod ? (
        <ErrorNotice title="Periodo no válido" message="La fecha inicial debe ser anterior o igual a la fecha final." />
      ) : null}
      {!showMovements && dataError ? (
        <ErrorNotice
          title="No se han podido actualizar los datos"
          message={dataError}
          onRetry={() => window.location.reload()}
        />
      ) : null}
      {!showMovements && dataLoading ? <LoadingState /> : null}
    </>
  );
}
