import type { FoundDocument, LookupPartyResponse, Party } from "@ticketya/erp-api/schemas/parties";
import { Loader2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatAddress, formatTaxStatus, hasTaxProblem, PARTY_KINDS, type PartyKind } from "@/lib/parties";
import { cn } from "@/lib/utils";

/** What we know about the document that was typed, below its field. */
export function LookupNotice({
  docType,
  loading,
  failed,
  result,
  name,
  differs,
  kind,
  onTake,
  onUse,
  onAddRole,
}: {
  docType: Party["docType"];
  loading: boolean;
  failed: boolean;
  result: LookupPartyResponse | undefined;
  /** The one in the form, which the user may have typed. */
  name: string;
  /** The form has something else than what was found. */
  differs: boolean;
  kind: PartyKind;
  onTake: (found: FoundDocument) => void;
  /** Null when editing: another one cannot take the place of the one that is open. */
  onUse: ((party: Party) => void) | null;
  onAddRole: () => void;
}) {
  const source = docType === "ruc" ? "SUNAT" : "RENIEC";
  if (loading) {
    return (
      <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
        <Loader2Icon className="size-4 animate-spin" aria-hidden /> Buscando en {source}…
      </p>
    );
  }
  if (failed || result?.status === "unavailable") {
    return <Notice warning>No pudimos consultar a {source}. Escribe los datos.</Notice>;
  }
  if (!result) return null;
  if (result.status === "not_found") {
    return (
      <Notice warning>
        {source} no tiene este {docType === "ruc" ? "RUC" : "DNI"}. Revisa el número antes de guardar.
      </Notice>
    );
  }
  if (result.status === "registered") {
    const { party } = result;
    const has = kind === "customer" ? party.isCustomer : party.isSupplier;
    const { one, plural } = PARTY_KINDS[kind];
    // Suppliers need a RUC.
    const canAdd = kind === "customer" || party.docType === "ruc";
    const other = PARTY_KINDS[kind === "customer" ? "supplier" : "customer"].one;
    return (
      <Notice warning>
        <span className="block font-medium">{party.name}</span>
        {!onUse
          ? "Ya tiene este documento. No puede haber dos con el mismo."
          : has
            ? `Ya está en tus ${plural.toLowerCase()}.`
            : !canAdd
              ? `Ya está registrado como ${other}.`
              : `Ya está registrado como ${other}. Puedes agregarlo también como ${one}, con los mismos datos.`}
        {onUse && (has || canAdd) ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="mt-2 flex h-11 lg:h-9"
            onClick={() => (has ? onUse(party) : onAddRole())}
          >
            {has ? `Usar este ${one}` : `Agregarlo como ${one}`}
          </Button>
        ) : null}
      </Notice>
    );
  }
  const { data } = result;
  const problem = hasTaxProblem(data);
  return (
    <Notice warning={problem}>
      {problem ? <span className="block font-medium">SUNAT lo reporta como {formatTaxStatus(data)}</span> : null}
      {!differs
        ? `Datos de ${source}. Revísalos antes de guardar.`
        : name !== data.name
          ? `${source} lo tiene como «${data.name}».`
          : `En ${source} su dirección es ${formatAddress(data)}.`}
      {differs ? (
        <Button type="button" variant="outline" size="sm" className="mt-2 flex h-9" onClick={() => onTake(data)}>
          Usar los datos de {source}
        </Button>
      ) : null}
    </Notice>
  );
}

function Notice({ warning = false, children }: { warning?: boolean; children: ReactNode }) {
  return (
    <div
      role="status"
      className={cn(
        "rounded-lg px-3 py-2 text-sm",
        warning ? "bg-warning/15 text-warning" : "bg-success/10 text-success",
      )}
    >
      {children}
    </div>
  );
}
