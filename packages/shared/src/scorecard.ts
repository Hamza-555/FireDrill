import { z } from "zod";

// DB row: services (the target system's services, discovered by recon)
export const Service = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  name: z.string(),
  signoz_service_name: z.string(),
  resilience_score: z.number().min(0).max(100).nullable(),
  observability_score: z.number().min(0).max(100).nullable(),
  created_at: z.string().datetime({ offset: true }),
});
export type Service = z.infer<typeof Service>;

// DB row: topology_edges
export const TopologyEdge = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  from_service: z.string(),
  to_service: z.string(),
  created_at: z.string().datetime({ offset: true }),
});
export type TopologyEdge = z.infer<typeof TopologyEdge>;

// Recon output (01-recon): the discovered graph before persistence
export const TopologyGraph = z.object({
  services: z.array(
    z.object({
      name: z.string(),
      signoz_service_name: z.string(),
      is_entry_point: z.boolean(),
    }),
  ),
  edges: z.array(
    z.object({ from_service: z.string(), to_service: z.string() }),
  ),
});
export type TopologyGraph = z.infer<typeof TopologyGraph>;

// DB row: reports
export const Report = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  content_md: z.string(),
  share_slug: z.string(),
  generated_at: z.string().datetime({ offset: true }),
});
export type Report = z.infer<typeof Report>;
