export function FormAlert({ children, error = false }: { children: string; error?: boolean }) {
  return <p className={'form-alert' + (error ? ' error' : '')} role={error ? 'alert' : 'status'}>{children}</p>;
}
