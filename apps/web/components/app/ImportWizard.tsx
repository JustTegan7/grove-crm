"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import {
  Accordion,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Pagination,
  Paper,
  Radio,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Stepper,
  Switch,
  Table,
  Text,
  ThemeIcon,
  Title,
} from "@mantine/core";
import { Dropzone } from "@mantine/dropzone";
import {
  IMPORT_FIELDS,
  IMPORT_FIELD_GROUPS,
  IMPORT_MAX_BYTES,
  LEAD_ACTION_LABELS,
  MERGE_STRATEGIES,
  MERGE_STRATEGY_LABELS,
  MULTI_FIELDS,
  NOTES_MODES,
  NOTES_MODE_LABELS,
  ROW_OUTCOME_LABELS,
  failedRowsCsv,
  importTemplateCsv,
  type FillableField,
  type ImportField,
  type LeadAction,
  type MergeStrategy,
  type NotesMode,
  type RowDecision,
} from "@grove/core";
import { analyzeImportAction, importContactsAction, previewImportAction } from "../../app/(app)/import/actions";
import { IconCheck, IconDownload, IconFile, IconUpload, IconX } from "./Icons";

type Opt = { id: string; label: string; isDefaultNew?: boolean };
type Member = { id: string; name: string };
type Data<T> = T extends { ok: true; data: infer D } ? D : never;
type Analysis = Data<Awaited<ReturnType<typeof analyzeImportAction>>>;
type Preview = Data<Awaited<ReturnType<typeof previewImportAction>>>;
type Done = Data<Awaited<ReturnType<typeof importContactsAction>>>;
type Review = Preview["reviews"][number];

const FIELD = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f])) as Record<ImportField, (typeof IMPORT_FIELDS)[number]>;
const DEFAULT = "__default";
const PAGE = 20;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Downloads a blank sheet with every Grove column, made in the browser. */
const downloadTemplate = () => download("grove-import-template.csv", importTemplateCsv());

/** The rows that failed, with their original cells and a "Grove error" column, ready to fix and import again. */
function downloadFailed(headers: string[], failures: { values: string[]; error: string }[]) {
  download("grove-import-failed-rows.csv", failedRowsCsv(headers, failures));
}

// Steps: 0 Upload, 1 Match columns, 2 Check rows, 3 Existing businesses, 4 Confirm, then results.
export function ImportWizard({ meId, stages, members }: { meId: string; stages: Opt[]; members: Member[] }) {
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mapping, setMapping] = useState<ImportField[]>([]);
  const [ownerId, setOwnerId] = useState(meId);
  const [stageId, setStageId] = useState(stages.find((s) => s.isDefaultNew)?.id ?? stages[0]?.id ?? "");
  const [stageMap, setStageMap] = useState<Record<string, string>>({});
  const [ownerMap, setOwnerMap] = useState<Record<string, string>>({});
  const [strategy, setStrategy] = useState<MergeStrategy>("review");
  const [notesMode, setNotesMode] = useState<NotesMode>("append");
  const [decisions, setDecisions] = useState<Record<string, RowDecision>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [onlyConflicts, setOnlyConflicts] = useState(true);
  const [page, setPage] = useState(1);
  const [pending, start] = useTransition();

  const stageOptions = stages.map((s) => ({ value: s.id, label: s.label }));
  const memberOptions = members.map((m) => ({ value: m.id, label: m.name }));

  type Overrides = Partial<{ stageMap: Record<string, string>; ownerMap: Record<string, string>; strategy: MergeStrategy; notesMode: NotesMode; decisions: Record<string, RowDecision> }>;
  const options = (o: Overrides = {}) => ({
    mapping,
    defaultOwnerId: ownerId,
    defaultStageId: stageId,
    stageMap: o.stageMap ?? stageMap,
    ownerMap: o.ownerMap ?? ownerMap,
    strategy: o.strategy ?? strategy,
    notesMode: o.notesMode ?? notesMode,
    decisions: o.decisions ?? decisions,
  });
  const form = (extra: object) => {
    const f = new FormData();
    if (file) f.set("file", file);
    f.set("options", JSON.stringify(extra));
    return f;
  };

  function reset() {
    setFile(null);
    setAnalysis(null);
    setMapping([]);
    setStageMap({});
    setOwnerMap({});
    setDecisions({});
    setPreview(null);
    setDone(null);
    setError("");
    setStep(0);
  }

  function pick(f: File | null) {
    reset();
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".csv")) return setError("That is not a .csv file. In Google Sheets use File, Download, Comma separated values (.csv).");
    if (f.size > IMPORT_MAX_BYTES) return setError("That file is over 2 MB. Split it into smaller files.");
    setFile(f);
    const fd = new FormData();
    fd.set("file", f);
    start(async () => {
      const res = await analyzeImportAction(fd);
      if (!res.ok) return setError(res.error);
      setAnalysis(res.data);
      setMapping(res.data.mapping);
      setStep(1);
    });
  }

  /** Any change to the column matching throws away the dry run and row choices, so the review always matches. */
  function change(fn: () => void) {
    fn();
    setPreview(null);
    setDecisions({});
    setError("");
  }

  function setColumn(i: number, v: ImportField) {
    change(() => {
      const prev = mapping[i];
      // A single-use field moves to the new column; Notes can sit on several.
      setMapping((m) => m.map((x, j) => (j === i ? v : v !== "skip" && !MULTI_FIELDS.has(v) && x === v ? "skip" : x)));
      if (v === "stage" || prev === "stage") setStageMap({});
      if (v === "owner" || prev === "owner") setOwnerMap({});
    });
  }

  /** Runs the dry run with the current choices and moves to `next` when it works. */
  function runPreview(o: Overrides = {}, next?: number) {
    setError("");
    start(async () => {
      const res = await previewImportAction(form(options(o)));
      if (!res.ok) return setError(res.error);
      setPreview(res.data);
      setStageMap(Object.fromEntries(res.data.stageValues.map((v) => [v.value.toLowerCase(), v.stageId])));
      setOwnerMap(Object.fromEntries(res.data.ownerValues.map((v) => [v.value.toLowerCase(), v.memberId])));
      if (next !== undefined) setStep(next);
    });
  }

  function runImport() {
    setError("");
    start(async () => {
      const res = await importContactsAction(form(options()));
      if (!res.ok) return setError(res.error);
      setDone(res.data);
      setStep(5);
    });
  }

  const decide = (line: number, patch: Partial<RowDecision> | null) =>
    setDecisions((d) => {
      const next = { ...d };
      if (patch === null) delete next[String(line)];
      else next[String(line)] = { ...next[String(line)], ...patch };
      return next;
    });

  // Field picker: grouped, searchable, and marks fields another column already uses.
  const fieldData = useMemo(
    () =>
      IMPORT_FIELD_GROUPS.map((group) => ({
        group,
        items: IMPORT_FIELDS.filter((f) => f.group === group).map((f) => ({ value: f.key, label: f.label })),
      })),
    [],
  );
  const usedBy = (key: ImportField, i: number) => mapping.some((m, j) => j !== i && m === key);
  const unmatched = IMPORT_FIELDS.filter((f) => f.key !== "skip" && !mapping.includes(f.key));
  const hasName = mapping.includes("name");
  const skipped = mapping.filter((m) => m === "skip").length;

  // Possible matches still waiting for a choice.
  const ambiguousOpen = (preview?.ambiguous ?? []).filter((a) => !decisions[String(a.line)]?.action && !decisions[String(a.line)]?.targetId);
  const reviews = (preview?.reviews ?? []).filter((r) => !onlyConflicts || r.conflicts.length > 0);
  const pageCount = Math.max(1, Math.ceil(reviews.length / PAGE));
  const shown = reviews.slice((Math.min(page, pageCount) - 1) * PAGE, Math.min(page, pageCount) * PAGE);

  const errorAlert = error ? (
    <Alert color="red" variant="light" title="Something needs a fix" role="alert" mt="md">
      {error}
    </Alert>
  ) : null;

  return (
    <div className="mt-6">
      <Stepper
        active={step}
        onStepClick={(s) => {
          // Only steps already reached can be revisited, and never after the import ran.
          if (done || pending) return;
          if (s === 0 || (s === 1 && analysis) || (s >= 2 && preview && s <= step)) setStep(s);
        }}
        allowNextStepsSelect={false}
        size="sm"
        iconSize={32}
        // Step descriptions hide on phones so the steps fit on one line.
        classNames={{ stepDescription: "hidden sm:block" }}
      >
        <Stepper.Step label="Upload" description="Your .csv file">
          <Stack gap="md" mt="lg">
            <Dropzone
              onDrop={(files) => pick(files[0] ?? null)}
              onReject={(r) => setError(r[0]?.errors[0]?.code === "file-too-large" ? "That file is over 2 MB. Split it into smaller files." : "That is not a .csv file.")}
              accept={{ "text/csv": [".csv"], "application/vnd.ms-excel": [".csv"], "text/plain": [".csv"] }}
              maxSize={IMPORT_MAX_BYTES}
              multiple={false}
              loading={pending}
              radius="md"
              aria-label="Choose a CSV file"
            >
              <Group justify="center" gap="lg" mih={150} style={{ pointerEvents: "none" }}>
                <Dropzone.Accept>
                  <ThemeIcon size={48} radius="xl" variant="light"><IconUpload /></ThemeIcon>
                </Dropzone.Accept>
                <Dropzone.Reject>
                  <ThemeIcon size={48} radius="xl" variant="light" color="red"><IconX /></ThemeIcon>
                </Dropzone.Reject>
                <Dropzone.Idle>
                  <ThemeIcon size={48} radius="xl" variant="light"><IconFile /></ThemeIcon>
                </Dropzone.Idle>
                <div>
                  <Text fw={700}>Drop your .csv here or click to choose it</Text>
                  <Text size="sm" c="dimmed" mt={4}>Up to 2 MB and 5,000 rows. The file is read once and never saved.</Text>
                </div>
              </Group>
            </Dropzone>

            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <Card padding="md">
                <Text fw={700} size="sm">Coming from Google Sheets?</Text>
                <Text size="sm" c="dimmed" mt={4}>Open the sheet, then File, Download, Comma separated values (.csv). Excel works too: Save As, CSV.</Text>
              </Card>
              <Card padding="md">
                <Text fw={700} size="sm">Starting fresh?</Text>
                <Text size="sm" c="dimmed" mt={4}>Get a sheet with every Grove column. Fill it in, then drop it above.</Text>
                <Button variant="light" size="xs" mt="sm" leftSection={<IconDownload />} onClick={downloadTemplate}>
                  Download template
                </Button>
              </Card>
            </SimpleGrid>
            {errorAlert}
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Match columns" description="Tell Grove what each one is">
          {analysis && (
            <Stack gap="md" mt="lg">
              <Group justify="space-between" align="flex-end" wrap="wrap">
                <div>
                  <Title order={2} size="h4">Match your columns</Title>
                  <Text size="sm" c="dimmed">
                    {file?.name}: {plural(analysis.rowCount, "row", "rows")}, {plural(analysis.headers.length, "column", "columns")}. We guessed the obvious ones. Business name is required.
                  </Text>
                </div>
                <Button variant="subtle" size="xs" onClick={() => setStep(0)}>Choose a different file</Button>
              </Group>

              {analysis.sensitive.length > 0 && (
                <Alert variant="light" title="Some columns are skipped on purpose">
                  Grove never stores financing, credit, SSN or loan data, so these are left out: <strong>{analysis.sensitive.join(", ")}</strong>.
                </Alert>
              )}

              <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
                {analysis.headers.map((h, i) => {
                  const locked = analysis.sensitive.includes(h);
                  const value = locked ? "skip" : mapping[i];
                  const samples = analysis.samples[i] ?? [];
                  return (
                    <Paper key={`${h}-${i}`} withBorder p="sm" style={{ opacity: value === "skip" ? 0.75 : 1 }}>
                      <Group justify="space-between" gap="xs" wrap="nowrap" align="flex-start">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <Text fw={700} size="sm" truncate title={h}>{h}</Text>
                          <Text size="xs" c="dimmed" truncate title={samples.join(", ")}>
                            {samples.length ? `e.g. ${samples.join(", ")}` : "Empty column"}
                          </Text>
                        </div>
                        <Select
                          w={190}
                          aria-label={`Grove field for ${h}`}
                          data={fieldData}
                          value={value}
                          disabled={locked || pending}
                          searchable
                          nothingFoundMessage="No field by that name"
                          maxDropdownHeight={320}
                          onChange={(v) => v && setColumn(i, v as ImportField)}
                          renderOption={({ option, checked }) => {
                            const f = FIELD[option.value as ImportField];
                            const taken = usedBy(f.key, i) && !MULTI_FIELDS.has(f.key) && f.key !== "skip";
                            return (
                              <div style={{ flex: 1 }}>
                                <Group gap={6} wrap="nowrap">
                                  <Text size="sm" fw={checked ? 700 : 500}>{f.label}</Text>
                                  {taken && <Badge size="xs" variant="light" color="gray">in use</Badge>}
                                </Group>
                                <Text size="xs" c="dimmed">{f.hint}</Text>
                              </div>
                            );
                          }}
                        />
                      </Group>
                      {value !== "skip" && <Text size="xs" c="dimmed" mt={6}>{FIELD[value].hint}</Text>}
                    </Paper>
                  );
                })}
              </SimpleGrid>

              {unmatched.length > 0 && (
                <Paper withBorder p="sm">
                  <Text size="sm" fw={700}>Grove fields not matched yet</Text>
                  <Text size="xs" c="dimmed">If your sheet has any of these, pick them in a column above. Anything left out can be added on the business later.</Text>
                  <Group gap={6} mt="xs">
                    {unmatched.map((f) => (
                      <Badge key={f.key} variant="light" color={f.key === "name" ? "red" : "gray"} title={f.hint}>{f.label}</Badge>
                    ))}
                  </Group>
                </Paper>
              )}

              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <Select
                  label="Owner when a row has no one assigned"
                  description={mapping.includes("owner") ? "Rows with a teammate in Assigned to keep that person." : "Every imported business goes to this person."}
                  data={memberOptions}
                  value={ownerId}
                  disabled={pending}
                  onChange={(v) => v && change(() => setOwnerId(v))}
                />
                <Select
                  label="Stage when a row has none"
                  description="Leads 14 or more days old in a follow-up stage come in as one decide task, not a pile of overdue follow-ups."
                  data={stageOptions}
                  value={stageId}
                  disabled={pending}
                  onChange={(v) => v && change(() => setStageId(v))}
                />
              </SimpleGrid>

              {errorAlert}
              <Group justify="space-between" mt="xs">
                <Text size="sm" c="dimmed">
                  {hasName ? `${plural(mapping.length - skipped, "column", "columns")} matched, ${skipped} skipped.` : "Pick the Business name column first."}
                </Text>
                <Group gap="xs">
                  <Button variant="default" onClick={() => setStep(0)} disabled={pending}>Back</Button>
                  <Button onClick={() => runPreview({}, 2)} disabled={!hasName} loading={pending}>Check rows</Button>
                </Group>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Check rows" description="Errors and possible matches">
          {preview && (
            <Stack gap="md" mt="lg">
              <div>
                <Title order={2} size="h4">Check the rows</Title>
                <Text size="sm" c="dimmed">Nothing is saved yet. Every row is counted once.</Text>
              </div>
              <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="sm">
                <Stat label="Rows in file" value={preview.counts.total} />
                <Stat label="New businesses" value={preview.counts.created} />
                <Stat label="Already in Grove" value={preview.counts.matches} />
                <Stat label="Need your choice" value={ambiguousOpen.length} tone={ambiguousOpen.length ? "warn" : undefined} />
                <Stat label="Rows with errors" value={preview.counts.failed} tone={preview.counts.failed ? "warn" : undefined} />
              </SimpleGrid>

              {preview.stageValues.length > 0 && (
                <ValueMap
                  title="Match your stage values"
                  hint="Values we could not match use the default stage. Stages only apply to new businesses."
                  values={preview.stageValues.map((v) => ({ value: v.value, picked: v.stageId }))}
                  current={stageMap}
                  options={stageOptions}
                  defaultLabel={`Default (${stages.find((s) => s.id === stageId)?.label ?? "stage"})`}
                  disabled={pending}
                  onPick={(k, id) => {
                    const next = { ...stageMap, [k]: id };
                    setStageMap(next);
                    runPreview({ stageMap: next });
                  }}
                />
              )}

              {preview.ownerValues.length > 0 && (
                <ValueMap
                  title="Match your Assigned to values"
                  hint="Names or emails we could not match go to the default owner. Owners only apply to new businesses."
                  values={preview.ownerValues.map((v) => ({ value: v.value, picked: v.memberId }))}
                  current={ownerMap}
                  options={memberOptions}
                  defaultLabel={`Default (${members.find((m) => m.id === ownerId)?.name ?? "owner"})`}
                  disabled={pending}
                  onPick={(k, id) => {
                    const next = { ...ownerMap, [k]: id };
                    setOwnerMap(next);
                    runPreview({ ownerMap: next });
                  }}
                />
              )}

              {preview.ambiguous.length > 0 && (
                <Paper withBorder p="sm">
                  <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                    <div>
                      <Text size="sm" fw={700}>Possible matches</Text>
                      <Text size="xs" c="dimmed">These rows look like a business already in Grove, but not clearly enough to merge on their own.</Text>
                    </div>
                    <Group gap="xs">
                      <Button size="xs" variant="default" disabled={pending} onClick={() => preview.ambiguous.forEach((a) => !decisions[String(a.line)] && decide(a.line, { action: "skip" }))}>Skip the rest</Button>
                      <Button size="xs" variant="default" disabled={pending} onClick={() => preview.ambiguous.forEach((a) => !decisions[String(a.line)] && decide(a.line, { action: "create" }))}>Add the rest as new</Button>
                    </Group>
                  </Group>
                  <Stack gap="xs" mt="sm">
                    {preview.ambiguous.map((a) => {
                      const d = decisions[String(a.line)];
                      const value = d?.targetId ? `t:${d.targetId}` : d?.action ?? null;
                      return (
                        <Group key={a.line} justify="space-between" wrap="wrap" gap="xs" p="xs" style={{ borderTop: "1px solid var(--border)" }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <Text size="sm" fw={700}>Row {a.line}: {a.name}</Text>
                            <Text size="xs" c="dimmed">{[a.reason, a.phone, a.address].filter(Boolean).join(" · ")}</Text>
                          </div>
                          <Select
                            w={300}
                            aria-label={`What to do with row ${a.line}`}
                            placeholder="Choose..."
                            value={value}
                            disabled={pending}
                            data={[
                              ...a.candidates.map((c) => ({ value: `t:${c.id}`, label: `Same as ${c.name}${c.phone ? ` (${c.phone})` : ""}` })),
                              { value: "create", label: "Different business: add as new" },
                              { value: "skip", label: "Skip this row" },
                            ]}
                            onChange={(v) => {
                              if (!v) return decide(a.line, null);
                              setDecisions((all) => ({ ...all, [String(a.line)]: v.startsWith("t:") ? { targetId: v.slice(2) } : { action: v as LeadAction } }));
                            }}
                          />
                        </Group>
                      );
                    })}
                  </Stack>
                </Paper>
              )}

              {preview.counts.failed > 0 && (
                <Accordion variant="separated" radius="md">
                  <Accordion.Item value="errors">
                    <Accordion.Control>Rows with errors ({preview.counts.failed})</Accordion.Control>
                    <Accordion.Panel>
                      <Stack gap={4}>
                        {preview.issues.filter((r) => r.outcome === "failed").map((e) => <Text key={e.line} size="sm" c="dimmed">Row {e.line}{e.name ? ` (${e.name})` : ""}: {e.reason}</Text>)}
                        <Group mt="xs">
                          <Button size="xs" variant="light" leftSection={<IconDownload />} onClick={() => downloadFailed(preview.headers, preview.failures)}>Download rows with errors</Button>
                        </Group>
                        <Text size="xs" c="dimmed">Fix them in the file and import it again. The rest are not held up.</Text>
                      </Stack>
                    </Accordion.Panel>
                  </Accordion.Item>
                </Accordion>
              )}

              {errorAlert}
              <Group justify="space-between" mt="xs">
                <Text size="sm" c="dimmed">{ambiguousOpen.length ? `Choose what to do with ${plural(ambiguousOpen.length, "possible match", "possible matches")} first.` : ""}</Text>
                <Group gap="xs">
                  <Button variant="default" onClick={() => setStep(1)} disabled={pending}>Back to columns</Button>
                  <Button disabled={ambiguousOpen.length > 0} loading={pending} onClick={() => runPreview({}, 3)}>Continue</Button>
                </Group>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Existing" description="Merge with what's in Grove">
          {preview && (
            <Stack gap="md" mt="lg">
              <div>
                <Title order={2} size="h4">Businesses already in Grove</Title>
                <Text size="sm" c="dimmed">
                  {preview.counts.matches
                    ? `${plural(preview.counts.matches, "business", "businesses")} in this file ${preview.counts.matches === 1 ? "is" : "are"} already in Grove. ${plural(preview.counts.conflicts, "has", "have")} values that differ.`
                    : "None of these businesses are in Grove yet, so there is nothing to merge."}{" "}
                  Owner, stage, follow-ups, tasks and history on existing businesses are never changed by an import.
                </Text>
              </div>

              {preview.counts.matches > 0 && (
                <>
                  <Radio.Group
                    label="For every match"
                    value={strategy}
                    onChange={(v) => {
                      setStrategy(v as MergeStrategy);
                      runPreview({ strategy: v as MergeStrategy });
                    }}
                  >
                    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mt="xs">
                      {MERGE_STRATEGIES.map((s) => (
                        <Paper key={s} withBorder p="sm">
                          <Radio value={s} disabled={pending} label={MERGE_STRATEGY_LABELS[s].label} description={MERGE_STRATEGY_LABELS[s].hint} />
                        </Paper>
                      ))}
                    </SimpleGrid>
                  </Radio.Group>

                  {strategy !== "skip" && (
                    <Select
                      label="Notes on businesses already in Grove"
                      description="Line breaks are kept. Notes already there are never added twice. Empty notes in the file never erase anything."
                      maw={420}
                      data={NOTES_MODES.map((m) => ({ value: m, label: NOTES_MODE_LABELS[m] }))}
                      value={notesMode}
                      disabled={pending}
                      onChange={(v) => {
                        if (!v) return;
                        setNotesMode(v as NotesMode);
                        runPreview({ notesMode: v as NotesMode });
                      }}
                    />
                  )}

                  {strategy !== "skip" && (
                    <Stack gap="sm">
                      <Group justify="space-between">
                        <Switch label="Only show businesses with different values" checked={onlyConflicts} onChange={(e) => { setOnlyConflicts(e.currentTarget.checked); setPage(1); }} />
                        {pageCount > 1 && <Pagination size="sm" total={pageCount} value={Math.min(page, pageCount)} onChange={setPage} />}
                      </Group>
                      {shown.length === 0 && <Text size="sm" c="dimmed">No differences to review. Missing info is filled in automatically.</Text>}
                      {shown.map((r) => (
                        <MatchCard key={r.line} review={r} decision={decisions[String(r.line)]} disabled={pending} onDecide={(p) => decide(r.line, p)} />
                      ))}
                      {preview.counts.matches > preview.reviews.length && <Text size="xs" c="dimmed">Showing {preview.reviews.length} of {preview.counts.matches}. The rest follow the choice above.</Text>}
                    </Stack>
                  )}
                </>
              )}

              {errorAlert}
              <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={() => setStep(2)} disabled={pending}>Back</Button>
                <Button loading={pending} onClick={() => runPreview({}, 4)}>Preview changes</Button>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Confirm" description="Last look">
          {preview && (
            <Stack gap="md" mt="lg">
              <div>
                <Title order={2} size="h4">Ready to import</Title>
                <Text size="sm" c="dimmed">This is exactly what will happen. Every row in the file has one result.</Text>
              </div>
              <Outcomes counts={preview.counts} />
              {preview.counts.followUps > 0 && <Text size="sm" c="dimmed">{plural(preview.counts.followUps, "follow-up reminder", "follow-up reminders")} will be added from the Next follow-up column.</Text>}

              {preview.sample.length > 0 && (
                <Paper withBorder radius="md" style={{ overflow: "hidden" }}>
                  <ScrollArea type="auto">
                    <Table striped highlightOnHover verticalSpacing="xs" fz="sm" miw={840}>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Row</Table.Th>
                          <Table.Th>New business</Table.Th>
                          <Table.Th>Contact</Table.Th>
                          <Table.Th>Role</Table.Th>
                          <Table.Th>Phone</Table.Th>
                          <Table.Th>Stage</Table.Th>
                          <Table.Th>Assigned to</Table.Th>
                          <Table.Th>Tier</Table.Th>
                          <Table.Th>Follow-up</Table.Th>
                          <Table.Th>Added</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {preview.sample.map((r) => (
                          <Table.Tr key={r.line}>
                            <Table.Td c="dimmed">{r.line}</Table.Td>
                            <Table.Td fw={700}>{r.name}</Table.Td>
                            <Table.Td c="dimmed">{r.contactName}</Table.Td>
                            <Table.Td c="dimmed">{r.contactRole}</Table.Td>
                            <Table.Td>{r.phone}</Table.Td>
                            <Table.Td>{r.stage}</Table.Td>
                            <Table.Td>{r.owner}</Table.Td>
                            <Table.Td>{r.tier}</Table.Td>
                            <Table.Td>{r.followUpOn}</Table.Td>
                            <Table.Td c="dimmed">{r.createdOn}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </ScrollArea>
                  {preview.counts.created > preview.sample.length && (
                    <Text size="xs" c="dimmed" px="sm" py={6} style={{ borderTop: "1px solid var(--border)" }}>
                      Showing the first {preview.sample.length} of {preview.counts.created}.
                    </Text>
                  )}
                </Paper>
              )}

              <IssueList issues={preview.issues} total={preview.counts.skipped + preview.counts.failed} />

              {errorAlert}
              <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={() => setStep(3)} disabled={pending}>Back</Button>
                <Button onClick={runImport} loading={pending} disabled={preview.counts.created + preview.counts.updated === 0 || preview.counts.needsReview > 0}>
                  {`Import: ${preview.counts.created} new, ${preview.counts.updated} updated`}
                </Button>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Completed>
          {done && (
            <Card padding="xl" mt="lg">
              <Stack gap="md">
                <Group gap="sm">
                  <ThemeIcon size={44} radius="xl" color={done.counts.failed ? "orange" : undefined}>{done.counts.failed ? <IconX /> : <IconCheck />}</ThemeIcon>
                  <div>
                    <Title order={2} size="h3">{done.counts.failed ? "Import finished with some failed rows" : "Import finished"}</Title>
                    <Text c="dimmed" size="sm">{done.message}</Text>
                  </div>
                </Group>
                <Outcomes counts={done.counts} />
                {done.counts.failed > 0 && (
                  <Alert color="orange" variant="light" title={`${plural(done.counts.failed, "row", "rows")} did not import`}>
                    Download them with the reason on each row, fix them, and import that file. Everything else is saved.
                    <Group mt="sm">
                      <Button size="xs" variant="light" leftSection={<IconDownload />} onClick={() => downloadFailed(done.headers, done.failures)}>Download failed rows</Button>
                    </Group>
                  </Alert>
                )}
                <IssueList issues={done.rows.filter((r) => r.outcome === "skipped" || r.outcome === "failed")} total={done.counts.skipped + done.counts.failed} />
                <Group gap="xs">
                  <Button component={Link} href="/businesses">See Businesses</Button>
                  <Button component={Link} href="/today" variant="light">Go to Today</Button>
                  <Button variant="subtle" onClick={reset}>Import another file</Button>
                </Group>
              </Stack>
            </Card>
          )}
        </Stepper.Completed>
      </Stepper>
    </div>
  );
}

/** The six numbers, with the sum spelled out so it is easy to trust. */
function Outcomes({ counts }: { counts: { total: number; created: number; updated: number; unchanged: number; skipped: number; failed: number } }) {
  return (
    <Stack gap={6}>
      <SimpleGrid cols={{ base: 2, sm: 6 }} spacing="sm">
        <Stat label="Rows processed" value={counts.total} />
        <Stat label={ROW_OUTCOME_LABELS.created} value={counts.created} />
        <Stat label={ROW_OUTCOME_LABELS.updated} value={counts.updated} />
        <Stat label={ROW_OUTCOME_LABELS.unchanged} value={counts.unchanged} />
        <Stat label={ROW_OUTCOME_LABELS.skipped} value={counts.skipped} />
        <Stat label={ROW_OUTCOME_LABELS.failed} value={counts.failed} tone={counts.failed ? "warn" : undefined} />
      </SimpleGrid>
      <Text size="xs" c="dimmed">
        {counts.created} + {counts.updated} + {counts.unchanged} + {counts.skipped} + {counts.failed} = {counts.total} rows
      </Text>
    </Stack>
  );
}

function IssueList({ issues, total }: { issues: { line: number; name: string; outcome: string; reason: string }[]; total: number }) {
  if (!issues.length) return null;
  return (
    <Accordion variant="separated" radius="md">
      <Accordion.Item value="issues">
        <Accordion.Control>Skipped and failed rows ({total})</Accordion.Control>
        <Accordion.Panel>
          <Stack gap={4}>
            {issues.map((r) => (
              <Text key={r.line} size="sm" c={r.outcome === "failed" ? "var(--overdue)" : "dimmed"}>
                Row {r.line}{r.name ? ` (${r.name})` : ""}: {r.reason}
              </Text>
            ))}
            {total > issues.length && <Text size="xs" c="dimmed">Showing the first {issues.length}.</Text>}
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

const ROW_ACTIONS: LeadAction[] = ["merge", "fill", "replace", "keep", "skip", "create"];

/** One business already in Grove: its values and the file's side by side, with a choice per field. */
function MatchCard({ review: r, decision, disabled, onDecide }: { review: Review; decision?: RowDecision; disabled: boolean; onDecide: (p: Partial<RowDecision> | null) => void }) {
  const action = decision?.action ?? DEFAULT;
  const notes = decision?.notes ?? DEFAULT;
  const skipped = decision?.action === "skip" || decision?.action === "create";
  const pickOf = (f: FillableField, fallback: string) => decision?.fields?.[f] ?? fallback;
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
        <div style={{ minWidth: 0, flex: 1 }}>
          <Text fw={700} size="sm">
            Row {r.line}: {r.importedName}
            {r.importedName !== r.existingName && <Text span c="dimmed" fw={500}> (in Grove as {r.existingName})</Text>}
          </Text>
          <Text size="xs" c="dimmed">
            {r.matchedBy}
            {r.combined.length > 0 && ` · also rows ${r.combined.join(", ")}`}
            {r.fills.length > 0 && ` · fills ${r.fills.map((f) => f.label.toLowerCase()).join(", ")}`}
          </Text>
        </div>
        <Group gap="xs">
          <Select
            w={230}
            size="xs"
            aria-label={`What to do with ${r.importedName}`}
            data={[{ value: DEFAULT, label: "Use the choice above" }, ...ROW_ACTIONS.map((a) => ({ value: a, label: LEAD_ACTION_LABELS[a] }))]}
            value={action}
            disabled={disabled}
            onChange={(v) => v && onDecide({ action: v === DEFAULT ? undefined : (v as LeadAction) })}
          />
          <Select
            w={210}
            size="xs"
            aria-label={`Notes for ${r.importedName}`}
            data={[{ value: DEFAULT, label: "Notes: use the choice above" }, ...NOTES_MODES.map((m) => ({ value: m, label: NOTES_MODE_LABELS[m] }))]}
            value={notes}
            disabled={disabled || skipped}
            onChange={(v) => v && onDecide({ notes: v === DEFAULT ? undefined : (v as NotesMode) })}
          />
        </Group>
      </Group>
      {!skipped && r.conflicts.length > 0 && (
        <ScrollArea type="auto" mt="xs">
          <Table verticalSpacing={4} fz="sm" miw={560}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Field</Table.Th>
                <Table.Th>In Grove</Table.Th>
                <Table.Th>In your file</Table.Th>
                <Table.Th>Keep</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {r.conflicts.map((c) => {
                const fallback = decision?.action === "replace" ? "imported" : decision?.action === "fill" || decision?.action === "keep" ? "existing" : c.use;
                const value = pickOf(c.field, fallback);
                return (
                  <Table.Tr key={c.field}>
                    <Table.Td fw={600}>{c.label}</Table.Td>
                    <Table.Td style={{ whiteSpace: "pre-wrap" }}>{c.existing}</Table.Td>
                    <Table.Td style={{ whiteSpace: "pre-wrap" }}>{c.imported}</Table.Td>
                    <Table.Td>
                      <SegmentedControl
                        size="xs"
                        disabled={disabled}
                        value={value === "merged" ? "merged" : value}
                        onChange={(v) => onDecide({ fields: { ...decision?.fields, [c.field]: v === "merged" ? undefined : (v as "existing" | "imported") } })}
                        data={[
                          { value: "existing", label: "Grove" },
                          { value: "imported", label: "File" },
                          ...(c.use === "merged" ? [{ value: "merged", label: "Both" }] : []),
                        ]}
                      />
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
      {!skipped && r.notes.imported && r.notes.existing && r.notes.imported !== r.notes.existing && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mt="xs">
          <div>
            <Text size="xs" fw={700}>Notes in Grove</Text>
            <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-wrap" }}>{r.notes.existing}</Text>
          </div>
          <div>
            <Text size="xs" fw={700}>Notes in your file</Text>
            <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-wrap" }}>{r.notes.imported}</Text>
          </div>
        </SimpleGrid>
      )}
    </Paper>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <Paper withBorder p="sm" ta="center">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fz={26} fw={800} c={tone === "warn" ? "var(--overdue)" : undefined}>{value}</Text>
    </Paper>
  );
}

/** One Select per distinct sheet value, for matching stage or teammate names. */
function ValueMap({
  title,
  hint,
  values,
  current,
  options,
  defaultLabel,
  disabled,
  onPick,
}: {
  title: string;
  hint: string;
  values: { value: string; picked: string }[];
  current: Record<string, string>;
  options: { value: string; label: string }[];
  defaultLabel: string;
  disabled: boolean;
  onPick: (key: string, id: string) => void;
}) {
  const data = [{ value: DEFAULT, label: defaultLabel }, ...options];
  return (
    <Paper withBorder p="sm">
      <Text size="sm" fw={700}>{title}</Text>
      <Text size="xs" c="dimmed">{hint}</Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mt="sm">
        {values.map((v) => {
          const k = v.value.toLowerCase();
          const picked = current[k] ?? v.picked;
          return (
            <Group key={v.value} gap="xs" wrap="nowrap">
              <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }} title={v.value}>{v.value}</Text>
              <Select
                w={230}
                aria-label={`Match ${v.value}`}
                data={data}
                value={picked || DEFAULT}
                disabled={disabled}
                onChange={(id) => id && onPick(k, id === DEFAULT ? "" : id)}
              />
            </Group>
          );
        })}
      </SimpleGrid>
    </Paper>
  );
}
