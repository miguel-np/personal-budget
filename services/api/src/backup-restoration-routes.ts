import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MovementContextSchema } from './movement-context.js';
import { BackupCreationError } from './backup-creation.js';
import { type BackupRestoration, OwnedBackupRestoration, type BackupRestorationReservation, RestorationError } from './backup-restoration.js';
import { restoreArchiveAuthenticationTimeoutMs } from './restore-review-deadlines.js';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const previewSchema=z.object({expectedMovementContext:MovementContextSchema,archiveSelectionId:uuid}).strict();
const commitSchema=z.object({expectedMovementContext:MovementContextSchema,reviewToken:uuid,confirmed:z.literal(true)}).strict();
function invalid(reply:FastifyReply){return reply.code(400).send({error:{code:'INVALID_REQUEST',message:'La solicitud de restauración no es válida.'}});}
function fail(reply:FastifyReply,error:unknown){
  if(error instanceof RestorationError||error instanceof BackupCreationError&&error.code==='MOVEMENT_CONTEXT_CHANGED')return reply.code(error.status).send({error:{code:error.code,message:error.message}});
  return reply.code(503).send({error:{code:'RESTORE_UNAVAILABLE',message:'No se pudo comprobar la disponibilidad de la restauración.'}});
}
export async function registerBackupRestorationRoutes(app:FastifyInstance,restoration:BackupRestoration|OwnedBackupRestoration):Promise<void>{
  const noStore={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('cache-control','no-store');}};
  const pending=new WeakMap<FastifyRequest,BackupRestorationReservation>();
  app.post('/api/v1/backups/restore/preview',noStore,async(request,reply)=>{
    const parsed=previewSchema.safeParse(request.body);
    if(!parsed.success||Object.keys(request.query as object).length)return invalid(reply);
    // Only the genuine owned preview may authenticate a full archive for
    // longer than normal socket inactivity. The IPC and owner deadlines
    // still independently reject late results; commit/body limits stay fixed.
    const socket=request.raw.socket,prior=socket.timeout??0,owned=restoration instanceof OwnedBackupRestoration;
    if(owned)socket.setTimeout(restoreArchiveAuthenticationTimeoutMs+15_000);
    try{return {data:await restoration.preview(parsed.data.expectedMovementContext,parsed.data.archiveSelectionId)};}
    catch(error){return fail(reply,error);}
    finally{if(owned&&!socket.destroyed)socket.setTimeout(prior);}
  });
  app.post('/api/v1/backups/restore/commit',{
    ...noStore,
    onResponse:async(request,reply)=>{
      const reservation=pending.get(request);pending.delete(request);
      if(reservation&&reply.statusCode===202&&reply.raw.writableFinished&&!request.raw.aborted)restoration.deliverAfterResponse(reservation);
    },
  },async(request,reply)=>{
    const parsed=commitSchema.safeParse(request.body);
    if(!parsed.success||Object.keys(request.query as object).length)return invalid(reply);
    try{
      const reservation=await restoration.reserve(parsed.data.expectedMovementContext,parsed.data.reviewToken);
      pending.set(request,reservation);return reply.code(202).send({data:{operationId:reservation.operationId,request:'submitted'}});
    }catch(error){return fail(reply,error);}
  });
}
