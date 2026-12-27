import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MovementContextSchema } from './movement-context.js';
import { BackupArchiveSelectionSchema } from './backup-archive-selection.js';
import { type BackupCreation, BackupCreationError, type BackupCreationReservation } from './backup-creation.js';

const previewSchema=z.object({expectedMovementContext:MovementContextSchema}).strict();
const restorePreviewSchema=previewSchema.extend({archive:BackupArchiveSelectionSchema});
const commitSchema=previewSchema.extend({
  reviewToken:z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u),
  confirmed:z.literal(true),
});
function invalid(reply:FastifyReply){return reply.code(400).send({error:{code:'INVALID_REQUEST',message:'La solicitud de copia no es válida.'}});}
function fail(reply:FastifyReply,error:unknown){
  if(error instanceof BackupCreationError)return reply.code(error.status).send({error:{code:error.code,message:error.message}});
  return reply.code(503).send({error:{code:'BACKUP_CREATION_UNAVAILABLE',message:'No se pudo comprobar la disponibilidad de la copia local.'}});
}
export async function registerBackupCreationRoutes(app:FastifyInstance,creation:BackupCreation,restoreEnabled=false):Promise<void>{
  const noStore={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('cache-control','no-store');}};
  const pending=new WeakMap<FastifyRequest,BackupCreationReservation>();
  app.post('/api/v1/backups/create/preview',noStore,async(request,reply)=>{
    const parsed=previewSchema.safeParse(request.body);
    if(!parsed.success||Object.keys(request.query as object).length)return invalid(reply);
    try{return {data:await creation.preview(parsed.data.expectedMovementContext)};}catch(error){return fail(reply,error);}
  });
  if(restoreEnabled)app.post('/api/v1/backups/restore/preview',noStore,async(request,reply)=>{
    const parsed=restorePreviewSchema.safeParse(request.body);
    if(!parsed.success||Object.keys(request.query as object).length)return invalid(reply);
    try{return {data:await creation.preview(parsed.data.expectedMovementContext,parsed.data.archive)};}catch(error){return fail(reply,error);}
  });
  const commitOptions={
    ...noStore,
    // Existing global admission/outer-gate onResponse hooks precede this
    // route-level hook. No dispatch from the request handler, onSend or abort.
    onResponse:async(request:FastifyRequest,reply:FastifyReply)=>{
      const reservation=pending.get(request);pending.delete(request);
      if(reservation&&reply.statusCode===202&&reply.raw.writableFinished&&!request.raw.aborted)creation.deliverAfterResponse(reservation);
    },
  };
  const commit=(restore:boolean)=>async(request:FastifyRequest,reply:FastifyReply)=>{
    const parsed=commitSchema.safeParse(request.body);
    if(!parsed.success||Object.keys(request.query as object).length)return invalid(reply);
    try{
      const reservation=await creation.reserve(parsed.data.expectedMovementContext,parsed.data.reviewToken,restore);
      pending.set(request,reservation);
      return reply.code(202).send({data:{operationId:reservation.operationId,request:'submitted'}});
    }catch(error){return fail(reply,error);}
  };
  app.post('/api/v1/backups/create/commit',commitOptions,commit(false));
  if(restoreEnabled)app.post('/api/v1/backups/restore/commit',commitOptions,commit(true));
}
