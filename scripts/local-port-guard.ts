import { createConnection } from 'node:net';

export async function requireFreePort(port: number): Promise<void> {
  const available = await new Promise<boolean>((done) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    const finish = (result: boolean) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1_000, () => finish(false));
  });
  if (!available) throw new Error('El puerto local ' + port + ' no está disponible. Detén la aplicación anterior antes de arrancar.');
}
