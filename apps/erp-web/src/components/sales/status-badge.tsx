import { Badge } from "@/components/ui/badge";
import { DOCUMENT_STATUSES, type DocumentStatus, statusTone } from "@/lib/document-status";
import { cn } from "@/lib/utils";

const TONES = {
  good: "bg-success/10 text-success",
  bad: "bg-destructive/10 text-destructive",
  waiting: "bg-warning/10 text-warning",
  over: "bg-muted text-muted-foreground",
};

export type Tone = keyof typeof TONES;

export const ToneBadge = ({ tone, children }: { tone: Tone; children: string }) => (
  <Badge className={cn(TONES[tone])}>{children}</Badge>
);

export const StatusBadge = ({ status }: { status: DocumentStatus }) => (
  <ToneBadge tone={statusTone(status)}>{DOCUMENT_STATUSES[status]}</ToneBadge>
);
