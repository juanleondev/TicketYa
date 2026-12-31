import { AUDIT_HIDDEN_FIELDS } from "@ticketya/erp-api/schemas/audit-log";
import { CREDIT_NOTE_REASONS } from "@ticketya/erp-api/schemas/sales-documents";
import { formatLimaDateTime } from "@ticketya/shared";
import { formatDate } from "./dates";
import { DOCUMENT_STATUSES } from "./document-status";
import { withIgv } from "./igv";
import { DOC_TYPES } from "./parties";
import { IGV_TYPES } from "./products";
import { describeRoles } from "./users";

/** Spanish names of what the audit log records. Whatever is missing here is shown as it comes. */
export const ENTITIES: Record<string, string> = {
  company: "Empresa",
  company_logo: "Logo",
  branch: "Sucursal",
  collection: "Cobro",
  customer_refund: "Devolución de dinero",
  warehouse: "Almacén",
  despatch_guide: "Guía de remisión",
  document_series: "Serie",
  igv_rate: "IGV",
  exchange_rate: "Tipo de cambio",
  party: "Cliente o proveedor",
  party_address: "Dirección de entrega",
  purchase: "Compra",
  product: "Producto",
  stock_adjustment: "Ajuste de stock",
  stock_count: "Conteo",
  stock_transfer: "Traslado",
  product_family: "Familia",
  product_group: "Grupo",
  brand: "Marca",
  carrier: "Transportista",
  driver: "Chofer",
  receivable: "Cuenta por cobrar",
  register_sale: "Venta de caja",
  sales_document: "Comprobante de venta",
  sales_void: "Anulación de comprobante",
  sunat_account: "Conexión con SUNAT",
  sunat_guide_account: "Credenciales de guías",
  sunat_pause: "Pausa del envío a SUNAT",
  supplier_credit_note: "Nota de crédito de proveedor",
  supplier_payment: "Pago a proveedor",
  supplier_refund: "Reembolso de proveedor",
  unit: "Unidad",
  user_access: "Acceso de usuario",
  vehicle: "Vehículo",
};

const VERBS: Record<string, string> = {
  created: "Registró",
  updated: "Cambió",
  deleted: "Eliminó",
  restored: "Recuperó",
  recovered: "Recuperó del respaldo",
  drafted: "Guardó el borrador",
  registered: "Registró",
  voided: "Anuló",
  loaded: "Cargó",
  received: "Recibió",
  cancelled: "Anuló",
  started: "Empezó",
  counted: "Contó",
  applied: "Aplicó",
  reloaded: "Volvió a cargar",
  sent: "Envió a SUNAT",
  "stock_transfer.sent": "Envió",
  "sales_void.created": "Pidió",
  retried: "Reintentó el envío",
  resumed: "Reanudó",
  credited: "Acreditó",
  settled: "Descontó el stock",
  closed: "Cerró",
  delivered: "Imprimió",
  link_made: "Creó el enlace para el cliente",
  link_turned_off: "Desactivó el enlace para el cliente",
  invoiced: "Emitió el comprobante",
  item_linked: "Concilió un ítem",
  held: "No pudo emitir el comprobante",
  void_requested: "Pidió anular",
  reopened: "Quedó sin comprobante",
};

const FIELDS: Record<string, string> = {
  checkedInSunat: "Revisado en el portal de SUNAT",
  goods: "Productos",
  returnedAt: "Volvieron al almacén",
  ruc: "RUC",
  legalName: "Razón social",
  name: "Nombre",
  tradeName: "Nombre comercial",
  address: "Dirección",
  ubigeo: "Ubigeo",
  allowNegativeStock: "Vender sin stock",
  phone: "Teléfono",
  mtcNumber: "Registro del MTC",
  idType: "Tipo de documento",
  idNumber: "Número de documento",
  firstNames: "Nombres",
  lastNames: "Apellidos",
  licence: "Licencia",
  plate: "Placa",
  description: "Descripción",
  establishmentCode: "Código de establecimiento",
  storeId: "Tienda de TicketYa",
  active: "En uso",
  isDefault: "Principal",
  type: "Tipo",
  series: "Serie",
  nextNumber: "Siguiente número",
  lastNumber: "Último número",
  validFrom: "Vigente desde",
  percentage: "Porcentaje",
  date: "Fecha",
  buy: "Compra",
  sell: "Venta",
  source: "Origen",
  enteredBy: "Registrado por",
  docType: "Tipo de documento",
  docNumber: "Número de documento",
  taxStatus: "Estado en SUNAT",
  taxCondition: "Condición en SUNAT",
  contactName: "Contacto",
  contactPhone: "Teléfono del contacto",
  contactEmail: "Correo del contacto",
  isCustomer: "Es cliente",
  isSupplier: "Es proveedor",
  sellerName: "Vendedor",
  paymentTermDays: "Días de crédito",
  creditLimit: "Límite de crédito",
  supplierCurrency: "Moneda",
  label: "Nombre",
  reference: "Referencia",
  contentType: "Formato",
  bytes: "Tamaño (bytes)",
  familyId: "Familia",
  sunatCode: "Código SUNAT",
  userId: "Usuario",
  roles: "Roles",
  branches: "Sucursales",
  code: "Código interno",
  sku: "Código comercial",
  previousCode: "Código anterior",
  barcode: "Código de barras",
  groupId: "Grupo",
  brandId: "Marca",
  unitId: "Unidad",
  supplierId: "Proveedor",
  igvType: "Tipo de IGV",
  listPrice: "Precio de lista",
  minPrice: "Precio mínimo",
  lastCostPen: "Último costo en soles, sin IGV",
  lastCostUsd: "Último costo en dólares, sin IGV",
  branchId: "Sucursal",
  warehouseId: "Almacén",
  status: "Estado",
  documentType: "Tipo de documento",
  number: "Número",
  issueDate: "Fecha de emisión",
  receivedDate: "Fecha de ingreso",
  returnedDate: "Fecha de devolución",
  purchase: "Compra",
  purchases: "Compras",
  paidDate: "Fecha de pago",
  currency: "Moneda",
  exchangeRate: "Tipo de cambio",
  discount: "Descuento sin IGV",
  igvRate: "IGV (%)",
  base: "Importe sin IGV",
  taxableBase: "Importe que paga IGV",
  igv: "IGV",
  total: "Total",
  createdBy: "Creado por",
  registeredAt: "Registrado el",
  registeredBy: "Registrado por",
  voidedAt: "Anulado el",
  voidedBy: "Anulado por",
  voidReason: "Motivo de anulación",
  lines: "Productos",
  issuedAt: "Emitido",
  soldAt: "Fecha de la venta",
  issuerRuc: "RUC de la empresa",
  issuerName: "Razón social",
  issuerAddress: "Dirección de la sucursal",
  issuerUbigeo: "Ubigeo de la sucursal",
  customerDocType: "Tipo de documento del cliente",
  customerDocNumber: "Documento del cliente",
  customerName: "Nombre del cliente",
  customerAddress: "Dirección del cliente",
  igvPercentage: "Tasa de IGV",
  taxed: "Gravado",
  exempt: "Exonerado",
  unaffected: "Inafecto",
  storeName: "Nombre de la tienda",
  pricesIncludeIgv: "Precios con IGV",
  requestedDocument: "Comprobante pedido",
  documentProblem: "Por qué no se emitió",
  item: "Ítem",
  product: "Producto",
  problem: "Por qué no descuenta stock",
  documentProblemDetail: "Detalle",
  documentTriedAt: "Último intento de emitirlo",
  waitingReason: "Motivo de la espera",
  movesStock: "Mueve stock",
  fromWarehouseId: "Almacén de salida",
  toWarehouseId: "Almacén de llegada",
  fromBranchId: "Sucursal de salida",
  toBranchId: "Sucursal de llegada",
  note: "Nota",
  sentAt: "Enviado",
  sentBy: "Envió",
  receivedAt: "Recibido",
  receivedBy: "Recibió",
  receivedNote: "Nota de llegada",
  hasDifferences: "Llegó distinto",
  cancelledAt: "Anulado",
  cancelledBy: "Anuló",
  cancelReason: "Motivo de la anulación",
  reason: "Motivo",
  startedAt: "Empezado",
  startedBy: "Empezó",
  appliedAt: "Aplicado",
  appliedBy: "Aplicó",
  counted: "Productos contados",
  different: "Con diferencias",
  paymentCondition: "Forma de pago",
  document: "Comprobante",
  amount: "Importe",
  paid: "Pagado",
  credited: "Acreditado",
  toReturn: "Por devolver al cliente",
  dueDate: "Vence",
  affected: "Comprobante que modifica",
  goodsLeft: "La mercadería salió",
  reasonCode: "Tipo de nota de crédito",
  customer: "Cliente",
  method: "Medio de pago",
  paper: "Papel",
  refundedDate: "Fecha de devolución",
  documents: "Comprobantes",
  solUser: "Usuario SOL",
  clientId: "ID de las credenciales",
  newSecret: "Escribió la clave",
  validTo: "Vigente hasta",
  namesRuc: "El certificado dice el RUC",
  newCertificate: "Subió un certificado",
  newPassword: "Escribió la contraseña SOL",
  issues: "Respuesta de SUNAT",
  resumedAt: "Reanudado",
  reasonText: "Detalle del motivo",
  recipientDocType: "Tipo de documento del destinatario",
  recipientDocNumber: "Documento del destinatario",
  recipientName: "Nombre del destinatario",
  transportDate: "Fecha del traslado",
  transport: "Transporte",
  grossWeight: "Peso bruto",
  weightUnit: "Unidad del peso",
  packages: "Bultos",
  originAddress: "Dirección de partida",
  originUbigeo: "Ubigeo de partida",
  destinationAddress: "Dirección de llegada",
  destinationUbigeo: "Ubigeo de llegada",
  destinationEstablishmentCode: "Código de la sucursal de llegada",
  transfer: "Traslado",
  guides: "Guías que factura",
};

/** Spanish names of the values of a field. */
const VALUES: Record<string, Record<string, string>> = {
  igvType: IGV_TYPES,
  docType: DOC_TYPES,
  customerDocType: DOC_TYPES,
  recipientDocType: DOC_TYPES,
  idType: DOC_TYPES,
  type: {
    factura: "Factura",
    boleta: "Boleta",
    factura_credit_note: "Nota de crédito de factura",
    boleta_credit_note: "Nota de crédito de boleta",
    despatch_guide: "Guía de remisión",
  },
  reasonCode: Object.fromEntries(Object.entries(CREDIT_NOTE_REASONS).map(([code, { name }]) => [code, name])),
  goods: { never_left: "No llegaron a salir", returned: "Salieron, y volvieron al stock" },
  reason: { sale: "Venta", branch_transfer: "Traslado entre sucursales", other: "Otro" },
  weightUnit: { KGM: "Kilogramos", TNE: "Toneladas" },
  documentType: { factura: "Factura", boleta: "Boleta", other: "Otro" },
  method: {
    cash: "Efectivo",
    wallet: "Billetera digital",
    card: "Tarjeta",
    transfer: "Transferencia",
    other: "Otro",
    retention: "Retención",
  },
  paymentCondition: { cash: "Al contado", credit: "Al crédito" },
  status: {
    open: "Abierto",
    applied: "Aplicado",
    sent: "En camino",
    received: "Recibido",
    ...DOCUMENT_STATUSES,
    draft: "Borrador",
    registered: "Registrada",
    void: "Anulada",
    done: "Anulado en SUNAT",
    refused: "SUNAT no lo anuló",
    late: "No se anuló",
    waiting: "En espera",
    to_invoice: "Sin comprobante",
    invoiced: "Con comprobante",
    void_pending: "Anulación pendiente",
    awaiting_sale: "Anulada antes de llegar",
  },
  waitingReason: { no_branch: "Su tienda no está enlazada a una sucursal" },
  documentProblem: {
    customer: "Datos del cliente",
    amounts: "Importes",
    other: "Otro",
    document: "Comprobante sin validez",
  },
  problem: {
    free_text: "Escrito a mano",
    other_catalog: "De otro catálogo",
    unknown_product: "Su producto no está en el ERP",
  },
  requestedDocument: { factura: "Factura", boleta: "Boleta" },
};

/**
 * `allBranches` says the same as `branches`, and whoever resumed is the user of the entry. The customer is
 * shown by the name that comes with it.
 */
const HIDDEN = new Set<string>([...AUDIT_HIDDEN_FIELDS, "allBranches", "resumedBy", "customerId"]);

/** `company.updated`: "Cambió · Empresa". */
export function describeAction(action: string, entity: string): string {
  const verb = action.slice(action.lastIndexOf(".") + 1);
  return `${VERBS[action] ?? VERBS[verb] ?? verb} · ${ENTITIES[entity] ?? entity}`;
}

export interface Change {
  field: string;
  before: string;
  after: string;
}

/** Fields with the id of another row. */
const NAMED = new Set([
  "branchId",
  "fromBranchId",
  "toBranchId",
  "warehouseId",
  "fromWarehouseId",
  "toWarehouseId",
  "familyId",
  "groupId",
  "brandId",
  "unitId",
  "supplierId",
]);

/** By id, of any kind of row. One that is missing here is shown by its id. */
export type Names = Readonly<Record<string, string>>;

const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A product of a purchase or of its credit note. */
interface Line {
  productName: string;
  igvType?: string | null;
  quantity: string;
  unitCost?: string | null;
}
const isLine = (value: unknown): value is Line => isRow(value) && "productName" in value && "quantity" in value;
/** `2.5000` -> `2.5`. */
const plain = (number: string) => (number.includes(".") ? number.replace(/\.?0+$/, "") : number);
/** Costs are kept without IGV, and shown with it once it is known: a draft has no rate yet. */
function lineText({ productName, quantity, unitCost, igvType }: Line, igvRate: unknown): string {
  const name = `${plain(quantity)} × ${productName}`;
  const cost = (value: string) => ` a ${plain(value)}`;
  if (igvType === "exempt" || igvType === "unaffected") return `${name}${unitCost ? cost(unitCost) : ""} (sin IGV)`;
  if (!unitCost) return name;
  return typeof igvRate === "string"
    ? `${name}${cost(withIgv(unitCost, igvRate))} con IGV`
    : `${name}${cost(unitCost)} más IGV`;
}

/** How the goods of a guide travel. */
function transportText({ kind, plate, driver, carrier }: Record<string, unknown>): string {
  if (kind === "public" && isRow(carrier)) return `Público: ${carrier.name} (${carrier.ruc})`;
  if (kind !== "private" || !isRow(driver)) return "Privado, en auto o moto";
  return `Privado: ${plate}, ${driver.firstNames} ${driver.lastNames} (${driver.idNumber}), licencia ${driver.licence}`;
}

function text(field: string, value: unknown, names: Names, row: Record<string, unknown>): string {
  if (field === "roles" && Array.isArray(value)) return describeRoles(value) || "—";
  if (field === "branches" && value === "all") return "Todas";
  if (typeof value === "string") {
    const name = NAMED.has(field) ? names[value] : VALUES[field]?.[value];
    if (name) return name;
  }
  if (field === "branches" && Array.isArray(value)) return value.map((id) => names[id] ?? id).join(", ") || "—";
  if (field === "lines" && Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value.join(", ") || "—";
  if (field === "issues" && Array.isArray(value)) {
    return value.map(({ code, message }) => `${message} (${code})`).join("; ") || "—";
  }
  // As in the screens of products.
  if (field === "code" && typeof value === "number") return String(value).padStart(6, "0");
  if (field === "transport" && isRow(value)) return transportText(value);
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Sí" : "No";
  if (Array.isArray(value) && value.every(isLine))
    return value.map((line) => lineText(line, row.igvRate)).join("; ") || "—";
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)) return formatLimaDateTime(value);
  return typeof value === "object" ? JSON.stringify(value) : formatDate(String(value));
}

/** The fields that changed, in the order of the row. */
export function describeChanges(
  { action, before, after }: { action: string; before: unknown; after: unknown },
  names: Names = {},
): Change[] {
  // Rows are only marked as deleted, so both sides are the same row: say what was deleted, or is back.
  const old = isRow(before) && !action.endsWith(".restored") ? before : {};
  const current = isRow(after) && !action.endsWith(".deleted") ? after : {};
  return [...new Set([...Object.keys(old), ...Object.keys(current)])]
    .filter((field) => !HIDDEN.has(field))
    .map((field) => {
      const change = {
        field: FIELDS[field] ?? field,
        before: text(field, old[field], names, old),
        after: text(field, current[field], names, current),
      };
      // Two suppliers, or groups of two families, may be called the same.
      if (
        NAMED.has(field) &&
        old[field] &&
        current[field] &&
        old[field] !== current[field] &&
        change.before === change.after
      ) {
        change.before += ` (${old[field]})`;
        change.after += ` (${current[field]})`;
      }
      return change;
    })
    .filter((change) => change.before !== change.after);
}
