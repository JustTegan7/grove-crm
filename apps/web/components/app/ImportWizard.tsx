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
  Paper,
  ScrollArea,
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
  MULTI_FIELDS,
  importTemplateCsv,
  type ImportField,
} from "@grove/core";
import { analyzeImportAction, importContactsAction, previewImportAction } from "../../app/(app)/import/actions";
import { IconCheck, IconDownload, IconFile, IconUpload, IconX } from "./Icons";

type Opt = { id: string; label: string; isDefaultNew?: boolean };
type Member = { id: string; name: string };

type Analysis = { headers: string[]; mapping: ImportField[]; samples: string[][]; sensitive: string[]; rowCount: number };
type Preview = {
  counts: { create: number; duplicates: number; filled: number; errors: number; followUps: number };
  sample: {
    line: number;
    name: string;
    contactName: string | null;
    contactRole: string | null;
    phone: string | null;
    email: string | null;
    stage: string;
    owner: string;
    tier: string | null;
    createdOn: string;
    followUpOn: string | null;
  }[];
  duplicates: { line: number; name: string; reason: string; filled: string[] }[];
  errors: { line: number; error: string }[];
  stageValues: { value: string; stageId: string }[];
  ownerValues: { value: string; memberId: string }[];
};
type Done = { created: number; filled: number; duplicates: number; errors: number; message: string };

const FIELD = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f])) as Record<ImportField, (typeof IMPORT_FIELDS)[number]>;
const DEFAULT = "__default";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Downloads a blank sheet with every Grove column, made in the browser. */
function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([importTemplateCsv()], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "grove-import-template.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function ImportWizard({ meId, stages, members }: { meId: string; stages: Opt[]; members: Member[] }) {
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mapping, setMapping] = useState<ImportField[]>([]);
  const [ownerId, setOwnerId] = useState(meId);
  const [stageId, setStageId] = useState(stages.find((s) => s.isDefaultNew)?.id ?? stages[0]?.id ?? "");
  const [stageMap, setStageMap] = useState<Record<string, string>>({});
  const [ownerMap, setOwnerMap] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [fillDupes, setFillDupes] = useState(true);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [pending, start] = useTransition();

  const stageOptions = stages.map((s) => ({ value: s.id, label: s.label }));
  const memberOptions = members.map((m) => ({ value: m.id, label: m.name }));

  const form = (extra?: object) => {
    const f = new FormData();
    if (file) f.set("file", file);
    if (extra) f.set("options", JSON.stringify(extra));
    return f;
  };
  const options = (maps?: { stageMap?: Record<string, string>; ownerMap?: Record<string, string> }, fill = fillDupes) => ({
    fillDuplicates: fill,
    mapping,
    defaultOwnerId: ownerId,
    defaultStageId: stageId,
    stageMap: maps?.stageMap ?? stageMap,
    ownerMap: maps?.ownerMap ?? ownerMap,
  });

  function reset() {
    setFile(null);
    setAnalysis(null);
    setMapping([]);
    setStageMap({});
    setOwnerMap({});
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

  /** Any change to the matching throws away the dry run, so the review always matches the choices. */
  function change(fn: () => void) {
    fn();
    setPreview(null);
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

  function runPreview(maps?: { stageMap?: Record<string, string>; ownerMap?: Record<string, string> }, fill?: boolean) {
    setError("");
    start(async () => {
      const res = await previewImportAction(form(options(maps, fill)));
      if (!res.ok) return setError(res.error);
      setPreview(res.data);
      setStageMap(Object.fromEntries(res.data.stageValues.map((v) => [v.value.toLowerCase(), v.stageId])));
      setOwnerMap(Object.fromEntries(res.data.ownerValues.map((v) => [v.value.toLowerCase(), v.memberId])));
      setStep(2);
    });
  }

  function runImport() {
    setError("");
    start(async () => {
      const res = await importContactsAction(form(options()));
      if (!res.ok) return setError(res.error);
      setDone(res.data);
      setStep(3);
    });
  }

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
          if (s === 0 || (s === 1 && analysis) || (s === 2 && preview)) setStep(s);
        }}
        allowNextStepsSelect={false}
        size="sm"
        iconSize={32}
        // Step descriptions hide on phones so the three steps fit on one line.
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
                  <Button onClick={() => runPreview()} disabled={!hasName} loading={pending}>Preview import</Button>
                </Group>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Review" description="Dry run, nothing saved">
          {preview && (
            <Stack gap="md" mt="lg">
              <div>
                <Title order={2} size="h4">Check the dry run</Title>
                <Text size="sm" c="dimmed">Nothing is saved yet. Change anything below and the numbers update.</Text>
              </div>

              <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="sm">
                <Stat label="Will create" value={preview.counts.create} />
                <Stat label="Duplicates" value={preview.counts.duplicates} />
                <Stat label="Will get missing info" value={preview.counts.filled} />
                <Stat label="Rows with errors" value={preview.counts.errors} tone={preview.counts.errors ? "warn" : undefined} />
                <Stat label="Follow-up reminders" value={preview.counts.followUps} />
              </SimpleGrid>

              {preview.stageValues.length > 0 && (
                <ValueMap
                  title="Match your stage values"
                  hint="Values we could not match use the default stage."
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
                  hint="Names or emails we could not match go to the default owner."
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

              {preview.counts.duplicates > 0 && (
                <Switch
                  checked={fillDupes}
                  disabled={pending}
                  label="Fill in missing info on businesses already in Grove"
                  description="Duplicates add only what is empty, like email, address or contact role, and add new notes. Nothing already there is changed."
                  onChange={(e) => {
                    const next = e.currentTarget.checked;
                    setFillDupes(next);
                    runPreview(undefined, next);
                  }}
                />
              )}
              {(preview.errors.length > 0 || preview.duplicates.length > 0) && (
                <Accordion variant="separated" radius="md">
                  {preview.errors.length > 0 && (
                    <Accordion.Item value="errors">
                      <Accordion.Control>Rows with errors ({preview.counts.errors})</Accordion.Control>
                      <Accordion.Panel>
                        <Stack gap={4}>
                          {preview.errors.map((e) => <Text key={e.line} size="sm" c="dimmed">Row {e.line}: {e.error}</Text>)}
                          {preview.counts.errors > preview.errors.length && <Text size="xs" c="dimmed">Showing the first {preview.errors.length}.</Text>}
                        </Stack>
                      </Accordion.Panel>
                    </Accordion.Item>
                  )}
                  {preview.duplicates.length > 0 && (
                    <Accordion.Item value="dupes">
                      <Accordion.Control>Duplicates ({preview.counts.duplicates})</Accordion.Control>
                      <Accordion.Panel>
                        <Stack gap={4}>
                          {preview.duplicates.map((d) => (
                            <Text key={d.line} size="sm" c="dimmed">
                              Row {d.line}: {d.name} ({d.reason.toLowerCase()}){d.filled.length > 0 && <Text span c="teal" fw={600}> adds {d.filled.join(", ").toLowerCase()}</Text>}
                            </Text>
                          ))}
                          {preview.counts.duplicates > preview.duplicates.length && <Text size="xs" c="dimmed">Showing the first {preview.duplicates.length}.</Text>}
                        </Stack>
                      </Accordion.Panel>
                    </Accordion.Item>
                  )}
                </Accordion>
              )}

              {preview.sample.length > 0 && (
                <Paper withBorder radius="md" style={{ overflow: "hidden" }}>
                  <ScrollArea type="auto">
                    <Table striped highlightOnHover verticalSpacing="xs" fz="sm" miw={840}>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Row</Table.Th>
                          <Table.Th>Business</Table.Th>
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
                  {preview.counts.create > preview.sample.length && (
                    <Text size="xs" c="dimmed" px="sm" py={6} style={{ borderTop: "1px solid var(--border)" }}>
                      Showing the first {preview.sample.length} of {preview.counts.create}.
                    </Text>
                  )}
                </Paper>
              )}

              {errorAlert}
              <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={() => setStep(1)} disabled={pending}>Back to columns</Button>
                <Button onClick={runImport} loading={pending} disabled={preview.counts.create === 0 && preview.counts.filled === 0}>
                  {preview.counts.create === 0 ? `Fill in ${plural(preview.counts.filled, "business", "businesses")}` : `Import ${plural(preview.counts.create, "business", "businesses")}`}
                </Button>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Completed>
          {done && (
            <Card padding="xl" mt="lg" ta="center">
              <ThemeIcon size={56} radius="xl" mx="auto"><IconCheck /></ThemeIcon>
              <Title order={2} size="h3" mt="md">{done.message}</Title>
              <Text c="dimmed" mt={4}>
                {plural(done.duplicates, "duplicate", "duplicates")} skipped, {plural(done.errors, "row", "rows")} with errors left out.
              </Text>
              <Group justify="center" gap="xs" mt="lg">
                <Button component={Link} href="/businesses">See Businesses</Button>
                <Button component={Link} href="/today" variant="light">Go to Today</Button>
                <Button variant="subtle" onClick={reset}>Import another file</Button>
              </Group>
            </Card>
          )}
        </Stepper.Completed>
      </Stepper>
    </div>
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
