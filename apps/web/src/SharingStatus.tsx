import { useRef, useState } from 'react';

interface Status {
  recent: { action: string; provider: string; at: string; status: number }[];
  profiles:
    | null
    | {
        alias: string;
        invalid?: boolean;
        permissions: string[];
        fields: Record<string, string[]>;
        last: null | { at: string; tool: string; result: string };
      }[];
}

export function SharingStatus() {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);
  async function load() {
    const current = ++revision.current;
    setError(false);
    setLoading(true);
    try {
      const response = await fetch('/api/v1/assistant/sharing/status', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const next = (await response.json()) as Status;
      if (!Array.isArray(next.recent) || !(next.profiles === null || Array.isArray(next.profiles))) throw new Error();
      if (current === revision.current) setStatus(next);
    } catch {
      if (current === revision.current) setError(true);
    } finally {
      if (current === revision.current) setLoading(false);
    }
  }
  return (
    <details
      className="panel personal-sharing"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary>Privacidad y actividad de IA y MCP</summary>
      <p>
        La autorización de una selección personal sirve para un envío. Solo se guardan en memoria las últimas 20 solicitudes
        de esta sesión del servidor, sin texto ni respuestas. El estado HTTP indica el resultado local y no garantiza la
        entrega.
      </p>
      <button className="button secondary" type="button" onClick={() => void load()}>
        Actualizar actividad
      </button>
      {loading && <p role="status">Cargando actividad local…</p>}
      {error && <p role="alert">No se pudo leer la actividad local.</p>}
      {status && !error && !loading && (
        <>
          <h3>Consultas, planes y búsquedas</h3>
          {!status.recent.length && <p>Sin solicitudes recientes.</p>}
          <ul>
            {status.recent.map((item, index) => (
              <li key={index}>
                {new Date(item.at).toLocaleString()} · {item.action} · {item.provider} · HTTP {item.status}
              </li>
            ))}
          </ul>
          <h3>Clientes MCP gestionados en este equipo</h3>
          <p>
            El modo clásico por variables de entorno no aparece aquí. El cliente puede reenviar datos a un proveedor
            desconocido. Revocar impide nuevas consultas de ese perfil y no recupera lo ya compartido.
          </p>
          {status.profiles === null && <p>No se pudieron leer los perfiles.</p>}
          {status.profiles?.length === 0 && <p>Sin perfiles gestionados activos.</p>}
          {status.profiles?.map((item) => (
            <article key={item.alias}>
              <h4>{item.alias}</h4>
              {item.invalid ? (
                <p>Perfil ilegible.</p>
              ) : (
                <>
                  {!item.permissions.length && <p>Sin permisos financieros.</p>}
                  <ul>
                    {item.permissions.map((name) => (
                      <li key={name}>
                        {name} · {item.fields[name]?.join(', ') ?? 'Todos los campos de la herramienta'}
                      </li>
                    ))}
                  </ul>
                  {item.last && (
                    <p>
                      Última llamada · {new Date(item.last.at).toLocaleString()} · {item.last.tool} · {item.last.result}
                    </p>
                  )}
                  <p>
                    Revoca el perfil con <code>npm run mcp:clients -- revoke {item.alias}</code>.
                  </p>
                </>
              )}
            </article>
          ))}
        </>
      )}
    </details>
  );
}
