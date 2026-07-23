import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parse as parseYaml, stringify as toYaml } from "yaml";
import {
  Playbook,
  capabilityMap,
  isExplicit,
  EXPERIMENT_LIBRARY,
  type ActionType,
  type PlaybookStep,
  type RemediationAction,
} from "@firedrill/shared";
import { Page } from "@/app/page";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { MultiSelect } from "@/features/audit/MultiSelect";
import { useAuditRun } from "@/features/audit/useAuditRun";
import { Field, NumberInput, Section, TextArea, TextInput, Toggle } from "./fields";
import { StepEditor } from "./StepEditor";
import { PlaybookPreview } from "./PlaybookPreview";

interface SavedPlaybook {
  id: string;
  name: string;
  description: string | null;
  spec: unknown;
  source: string;
  updated_at: string;
}

const REMEDIATION_ACTIONS: RemediationAction[] = [
  "create_alert",
  "create_dashboard",
  "config_suggestion",
];

function blankPlaybook(discovered: string[]): Playbook {
  const caps = capabilityMap(discovered);
  // Seed the first step with a fault that actually has a live target, so a new
  // playbook is runnable immediately rather than starting in an error state.
  const seeded = EXPERIMENT_LIBRARY.find((t) => (caps[t.action_type] ?? []).length);
  const action = seeded?.action_type ?? "cpu-stress";
  return Playbook.parse({
    metadata: { name: "new-drill", description: "" },
    spec: {
      steps: [
        {
          name: "step-1",
          action,
          services: (caps[action] ?? []).slice(0, 1),
          params: { duration_s: seeded?.default_params.duration_s ?? 60 },
          expect: { should_alert: true, max_time_to_detect_s: 120 },
        },
      ],
    },
  });
}

export function PlaybooksPage() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<Playbook | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { running, stage, progress, error: runError, launch } = useAuditRun();

  const canEdit = currentOrg?.role === "admin" || currentOrg?.role === "operator";

  const { data: discovered = [] } = useQuery({
    queryKey: ["service-names", currentOrg?.id],
    enabled: !!currentOrg?.id,
    queryFn: async (): Promise<string[]> => {
      const { data, error: e } = await supabase
        .from("services")
        .select("signoz_service_name")
        .eq("org_id", currentOrg!.id)
        .order("signoz_service_name");
      if (e) throw e;
      return (data ?? []).map((r: { signoz_service_name: string }) => r.signoz_service_name);
    },
  });

  const { data: saved = [], isLoading } = useQuery({
    queryKey: ["playbooks", currentOrg?.id],
    enabled: !!currentOrg?.id,
    queryFn: async (): Promise<SavedPlaybook[]> => {
      const { data, error: e } = await supabase
        .from("playbooks")
        .select("id, name, description, spec, source, updated_at")
        .eq("org_id", currentOrg!.id)
        .order("updated_at", { ascending: false });
      if (e) throw e;
      return (data ?? []) as SavedPlaybook[];
    },
  });

  const capabilities = useMemo(() => capabilityMap(discovered), [discovered]);
  const yaml = useMemo(() => (draft ? toYaml(draft) : ""), [draft]);
  const existingNames = useMemo(() => new Set(saved.map((p) => p.name)), [saved]);

  // Saving under a name that already exists upserts onto that row. Say so
  // BEFORE the click, not after it silently overwrote someone's playbook.
  const willOverwrite =
    !!draft && editingId === null && existingNames.has(draft.metadata.name);

  // ── mutations on the draft ──────────────────────────────────
  function patchSpec(patch: Partial<Playbook["spec"]>) {
    setDraft((d) => (d ? { ...d, spec: { ...d.spec, ...patch } } : d));
  }
  function patchStep(i: number, patch: Partial<PlaybookStep>) {
    setDraft((d) => {
      if (!d?.spec.steps) return d;
      const steps = d.spec.steps.map((s, j) => (j === i ? { ...s, ...patch } : s));
      return { ...d, spec: { ...d.spec, steps } };
    });
  }
  function moveStep(i: number, dir: -1 | 1) {
    setDraft((d) => {
      if (!d?.spec.steps) return d;
      const steps = [...d.spec.steps];
      const j = i + dir;
      if (j < 0 || j >= steps.length) return d;
      [steps[i], steps[j]] = [steps[j], steps[i]];
      return { ...d, spec: { ...d.spec, steps } };
    });
  }

  function openNew() {
    setDraft(blankPlaybook(discovered));
    setEditingId(null);
    setNote(null);
    setError(null);
  }

  function openSaved(row: SavedPlaybook) {
    const parsed = Playbook.safeParse(row.spec);
    if (!parsed.success) {
      setError(`"${row.name}" failed validation — it may predate a schema change.`);
      return;
    }
    setDraft(parsed.data);
    setEditingId(row.id);
    setNote(null);
    setError(null);
  }

  function doImport() {
    setError(null);

    // Empty input parses to null, which zod reports as
    // "(root): Expected object, received null" — technically true and useless.
    if (!importText.trim()) {
      setError("Paste a playbook first — the box is empty.");
      return;
    }

    try {
      const raw = parseYaml(importText);
      if (raw === null || typeof raw !== "object") {
        setError(
          "That doesn't look like a playbook. Expected a YAML mapping starting with `apiVersion: firedrill/v1`.",
        );
        return;
      }
      const parsed = Playbook.safeParse(raw);
      if (!parsed.success) {
        setError(
          "Invalid playbook — " +
            parsed.error.issues
              .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
              .join("; "),
        );
        return;
      }
      setDraft(parsed.data);
      setEditingId(null);
      setImportOpen(false);
      setImportText("");
      setNote("Imported. Review the dry run before saving or running.");
    } catch (err) {
      setError(`Not valid YAML — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function save() {
    if (!draft || !currentOrg) return;
    setBusy(true);
    setError(null);
    setNote(null);
    const { data, error: e } = await supabase
      .from("playbooks")
      .upsert(
        {
          ...(editingId ? { id: editingId } : {}),
          org_id: currentOrg.id,
          name: draft.metadata.name,
          description: draft.metadata.description ?? null,
          spec: draft,
          source: "ui",
          created_by: session?.user.id ?? null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "org_id,name" },
      )
      .select("id")
      .single();
    setBusy(false);
    if (e) {
      setError(e.message);
      return;
    }
    const wasUpdate = editingId !== null || existingNames.has(draft.metadata.name);
    setEditingId(data.id as string);
    setNote(
      wasUpdate
        ? `Updated “${draft.metadata.name}” in the library.`
        : `Saved “${draft.metadata.name}” to the library.`,
    );
    void queryClient.invalidateQueries({ queryKey: ["playbooks", currentOrg.id] });
  }

  async function run() {
    if (!draft || !currentOrg || running) return;
    setError(null);
    setNote(null);
    // Launch and FOLLOW it. This previously navigated to /experiments
    // immediately, which looked identical to having done nothing: the run takes
    // minutes and nothing on that page was tracking it.
    await launch({
      orgId: currentOrg.id,
      userId: session?.user.id ?? null,
      playbook: draft,
      playbookId: editingId,
    });
  }

  async function remove(row: SavedPlaybook) {
    const { error: e } = await supabase.from("playbooks").delete().eq("id", row.id);
    if (e) {
      setError(e.message);
      return;
    }
    if (editingId === row.id) {
      setDraft(null);
      setEditingId(null);
    }
    void queryClient.invalidateQueries({ queryKey: ["playbooks", currentOrg!.id] });
  }

  function download() {
    if (!draft) return;
    const blob = new Blob([yaml], { type: "text/yaml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${draft.metadata.name}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── list view ───────────────────────────────────────────────
  if (!draft) {
    return (
      <Page
        title="Playbooks"
        subtitle="Design a drill: what to attack, how, and what should notice."
      >
        <div className="mb-4 flex flex-wrap gap-2">
          <button
            onClick={openNew}
            disabled={!canEdit}
            className="rounded-md bg-[--color-accent] px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            New playbook
          </button>
          <button
            onClick={() => setImportOpen((o) => !o)}
            disabled={!canEdit}
            className="rounded-md border border-[--color-border] px-4 py-2 text-sm transition hover:bg-[--color-surface] disabled:opacity-50"
          >
            Import YAML
          </button>
        </div>

        {importOpen && (
          <div className="mb-4 space-y-2 rounded-lg border border-[--color-border] p-4">
            <p className="text-xs text-[--color-muted]">
              Paste a playbook — the same format the CLI reads from{" "}
              <code>playbooks/*.yaml</code>.
            </p>
            <TextArea
              value={importText}
              onChange={setImportText}
              rows={10}
              placeholder={"apiVersion: firedrill/v1\nkind: Playbook\nmetadata:\n  name: my-drill"}
            />
            <button
              onClick={doImport}
              className="rounded-md bg-[--color-accent] px-3 py-1.5 text-sm font-semibold text-white"
            >
              Load into editor
            </button>
          </div>
        )}

        {error && (
          <p className="mb-4 rounded-md border border-[--color-danger]/40 bg-[--color-danger]/5 p-3 text-sm text-[--color-danger]">
            {error}
          </p>
        )}

        {isLoading && <Note>Loading…</Note>}
        {!isLoading && saved.length === 0 && (
          <Note>
            No saved playbooks yet. Create one here, or run{" "}
            <code>pnpm --filter @firedrill/agent playbook &lt;file&gt; --save</code>.
          </Note>
        )}

        <div className="space-y-2">
          {saved.map((row) => (
            <div
              key={row.id}
              className="flex items-start gap-3 rounded-lg border border-[--color-border] p-4"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => openSaved(row)}
                    className="font-medium text-[--color-accent] hover:underline"
                  >
                    {row.name}
                  </button>
                  <span className="rounded bg-[--color-surface] px-1.5 py-0.5 text-[0.65rem] uppercase text-[--color-muted]">
                    {row.source}
                  </span>
                </div>
                {row.description && (
                  <p className="mt-1 text-sm text-[--color-muted]">{row.description}</p>
                )}
              </div>
              <button
                onClick={() => remove(row)}
                disabled={!canEdit}
                className="text-xs text-[--color-muted] hover:text-[--color-danger] disabled:opacity-40"
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      </Page>
    );
  }

  // ── editor view ─────────────────────────────────────────────
  const explicit = isExplicit(draft);

  return (
    <Page
      title={editingId ? "Edit playbook" : "New playbook"}
      subtitle="Everything on the right is a real dry run — the same expansion the agent uses."
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          onClick={() => {
            setDraft(null);
            setEditingId(null);
          }}
          className="rounded-md border border-[--color-border] px-3 py-1.5 text-sm hover:bg-[--color-surface]"
        >
          ← Back
        </button>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            onClick={download}
            className="rounded-md border border-[--color-border] px-3 py-1.5 text-sm hover:bg-[--color-surface]"
          >
            Download YAML
          </button>
          <button
            onClick={save}
            disabled={busy || running || !canEdit}
            className="rounded-md border border-[--color-border] px-3 py-1.5 text-sm hover:bg-[--color-surface] disabled:opacity-50"
          >
            {busy ? "Saving…" : willOverwrite ? "Overwrite in library" : "Save to library"}
          </button>
          <button
            onClick={run}
            disabled={busy || running || !canEdit}
            className="inline-flex items-center gap-2 rounded-md bg-[--color-accent] px-4 py-1.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
          >
            {running ? (
              <>
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                {stage ?? "Starting"}…
                {progress && ` (${progress.index}/${progress.total})`}
              </>
            ) : (
              "Run now"
            )}
          </button>
        </div>
      </div>

      {note && (
        <p className="mb-4 rounded-md border border-[--color-accent]/40 bg-[--color-accent]/5 p-3 text-sm">
          ✓ {note}
        </p>
      )}
      {(error || runError) && (
        <p className="mb-4 rounded-md border border-[--color-danger]/40 bg-[--color-danger]/5 p-3 text-sm text-[--color-danger]">
          {error ?? runError}
        </p>
      )}
      {running && (
        <p className="mb-4 rounded-md border border-[--color-accent]/40 bg-[--color-accent]/5 p-3 text-sm">
          Running{stage ? ` — ${stage}` : ""}
          {progress ? ` (experiment ${progress.index} of ${progress.total})` : ""}. The
          agent must be running to pick this up. Jumping to the live timeline as
          soon as the plan lands…
        </p>
      )}
      {willOverwrite && !running && (
        <p className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-500">
          A playbook named “{draft.metadata.name}” already exists — saving will
          overwrite it. Rename it above to keep both.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        {/* ── form ── */}
        <div className="space-y-4">
          <Section title="Metadata">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" hint="kebab-case; unique per org.">
                <TextInput
                  mono
                  value={draft.metadata.name}
                  onChange={(name) =>
                    setDraft({ ...draft, metadata: { ...draft.metadata, name } })
                  }
                />
              </Field>
              <Field label="Description">
                <TextInput
                  value={draft.metadata.description ?? ""}
                  placeholder="What question does this drill answer?"
                  onChange={(description) =>
                    setDraft({
                      ...draft,
                      metadata: { ...draft.metadata, description: description || undefined },
                    })
                  }
                />
              </Field>
            </div>
          </Section>

          <Section
            title="Planning"
            description={
              explicit
                ? "Explicit: you list the steps. Deterministic — same experiments every run."
                : "AI: the planner designs the steps, confined to your targets and fault types."
            }
          >
            <div className="flex gap-2">
              <ModeButton
                active={explicit}
                onClick={() => {
                  if (explicit) return;
                  setDraft({
                    ...draft,
                    spec: { ...draft.spec, steps: blankPlaybook(discovered).spec.steps },
                  });
                }}
                label="Explicit steps"
              />
              <ModeButton
                active={!explicit}
                onClick={() => patchSpec({ steps: undefined })}
                label="Let the AI plan"
              />
            </div>
          </Section>

          <Section
            title="Targets"
            description="Which services this drill may touch. Empty = all discovered. Infra and FireDrill's own services are always excluded."
          >
            <MultiSelect
              label="Services"
              emptyMeans="All discovered"
              options={discovered.map((s) => ({ value: s, label: s }))}
              selected={
                draft.spec.targets.services === "*" ? [] : draft.spec.targets.services
              }
              onChange={(services) =>
                patchSpec({
                  targets: {
                    ...draft.spec.targets,
                    services: services.length ? services : "*",
                  },
                })
              }
            />
          </Section>

          {explicit ? (
            <Section
              title="Experiments"
              description="Ordered least → most disruptive, so a drill stopped early still produced signal."
              actions={
                <button
                  onClick={() => {
                    const base = blankPlaybook(discovered).spec.steps![0];
                    patchSpec({
                      steps: [
                        ...(draft.spec.steps ?? []),
                        { ...base, name: `step-${(draft.spec.steps?.length ?? 0) + 1}` },
                      ],
                    });
                  }}
                  className="rounded-md border border-[--color-border] px-2.5 py-1 text-xs hover:bg-[--color-surface]"
                >
                  + Add experiment
                </button>
              }
            >
              <div className="space-y-3">
                {(draft.spec.steps ?? []).map((step, i) => (
                  <StepEditor
                    key={i}
                    step={step}
                    index={i}
                    capabilities={capabilities}
                    onChange={(patch) => patchStep(i, patch)}
                    onRemove={() =>
                      patchSpec({
                        steps: (draft.spec.steps ?? []).filter((_, j) => j !== i),
                      })
                    }
                    onMove={(dir) => moveStep(i, dir)}
                    canMoveUp={i > 0}
                    canMoveDown={i < (draft.spec.steps?.length ?? 0) - 1}
                  />
                ))}
              </div>
            </Section>
          ) : (
            <Section title="AI planning constraints">
              <div className="space-y-3">
                <Field label="Fault types the planner may use" hint="Empty = all.">
                  <MultiSelect
                    label="Fault types"
                    emptyMeans="All types"
                    options={EXPERIMENT_LIBRARY.map((t) => ({
                      value: t.action_type,
                      label: t.title,
                      hint: t.action_type,
                    }))}
                    selected={draft.spec.plan.actions}
                    onChange={(actions) =>
                      patchSpec({
                        plan: { ...draft.spec.plan, actions: actions as ActionType[] },
                      })
                    }
                  />
                </Field>
                <Field label="Max experiments">
                  <NumberInput
                    value={draft.spec.plan.max_experiments}
                    min={1}
                    max={5}
                    onChange={(max_experiments) =>
                      patchSpec({ plan: { ...draft.spec.plan, max_experiments } })
                    }
                  />
                </Field>
                <Field label="Focus" hint="Free-text steer for the planner.">
                  <TextArea
                    value={draft.spec.plan.focus ?? ""}
                    placeholder="Prefer entry points with real traffic."
                    onChange={(focus) =>
                      patchSpec({ plan: { ...draft.spec.plan, focus: focus || undefined } })
                    }
                  />
                </Field>
              </div>
            </Section>
          )}

          <Section
            title="Execution & safety"
            description="Experiments always run one at a time — concurrent faults make the observation window uninterpretable."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Cooldown between experiments" hint="Lets one fault's tail drain.">
                <NumberInput
                  value={draft.spec.execution.cooldown_s}
                  min={0}
                  max={600}
                  step={5}
                  suffix="seconds"
                  onChange={(cooldown_s) =>
                    patchSpec({ execution: { ...draft.spec.execution, cooldown_s } })
                  }
                />
              </Field>
              <Field label="Max total injected fault" hint="Checked before anything runs.">
                <NumberInput
                  value={draft.spec.guardrails.max_total_fault_s}
                  min={5}
                  max={3600}
                  step={30}
                  suffix="seconds"
                  onChange={(max_total_fault_s) =>
                    patchSpec({
                      guardrails: { ...draft.spec.guardrails, max_total_fault_s },
                    })
                  }
                />
              </Field>
            </div>
            <div className="mt-3">
              <Toggle
                checked={draft.spec.execution.stop_on_failure}
                onChange={(stop_on_failure) =>
                  patchSpec({ execution: { ...draft.spec.execution, stop_on_failure } })
                }
                label="Stop the drill if an experiment fails to inject"
                hint="Off by default — a runner hiccup shouldn't cost you the rest of the run."
              />
            </div>
          </Section>

          <Section
            title="Remediation"
            description="Applying a fix to SigNoz always requires human approval, whatever this says."
          >
            <Toggle
              checked={draft.spec.remediation.propose}
              onChange={(propose) =>
                patchSpec({ remediation: { ...draft.spec.remediation, propose } })
              }
              label="Propose fixes for what the audit finds"
            />
            <Field label="Fix types allowed" className="mt-3">
              <MultiSelect
                label="Allowed"
                emptyMeans="None"
                options={REMEDIATION_ACTIONS.map((a) => ({ value: a, label: a }))}
                selected={draft.spec.remediation.allow}
                onChange={(allow) =>
                  patchSpec({
                    remediation: {
                      ...draft.spec.remediation,
                      allow: allow as RemediationAction[],
                    },
                  })
                }
              />
            </Field>
          </Section>
        </div>

        {/* ── preview + YAML ── */}
        <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <div className="rounded-lg border border-[--color-border] p-4">
            <PlaybookPreview playbook={draft} discovered={discovered} />
          </div>

          <div className="rounded-lg border border-[--color-border] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">YAML</h2>
              <button
                onClick={() => void navigator.clipboard.writeText(yaml)}
                className="text-xs text-[--color-accent] hover:underline"
              >
                Copy
              </button>
            </div>
            <pre className="max-h-96 overflow-auto rounded bg-[--color-surface] p-3 text-[0.7rem] leading-relaxed">
              {yaml}
            </pre>
            <p className="mt-2 text-xs text-[--color-muted]">
              Commit this to <code>playbooks/</code> to run it from CI or the CLI.
            </p>
          </div>
        </div>
      </div>
    </Page>
  );
}

function ModeButton({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md border px-3 py-1.5 text-sm transition ${
        active
          ? "border-[--color-accent] bg-[--color-accent]/10 text-[--color-accent]"
          : "border-[--color-border] text-[--color-muted] hover:bg-[--color-surface]"
      }`}
    >
      {label}
    </button>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-[--color-border] p-8 text-sm text-[--color-muted]">
      {children}
    </div>
  );
}
