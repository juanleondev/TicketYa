import { Fragment, type ReactNode } from "react";
import { formatAddress } from "@/lib/parties";

/* What the printed documents have in common. */

export const Rule = () => <div className="my-1.5 border-black border-t border-dashed" />;

export const Logo = ({ src, className }: { src?: string; className: string }) =>
  // biome-ignore lint/performance/noImgElement: a data URL, there is nothing to optimize.
  src ? <img src={src} alt="" className={`object-contain ${className}`} /> : null;

interface IssuerProps {
  document: { issuer: { ruc: string; name: string; address: string | null; ubigeo: string | null } };
  phone?: string | null;
  withRuc?: boolean;
}
export function Issuer({ document: { issuer }, phone, withRuc = false }: IssuerProps) {
  const address = formatAddress(issuer);
  return (
    <div className="min-w-0 wrap-anywhere">
      <p className="font-bold text-[1.2em]">{issuer.name}</p>
      {withRuc ? <p className="tabular-nums">RUC {issuer.ruc}</p> : null}
      {address ? <p>{address}</p> : null}
      {phone ? <p>Tel. {phone}</p> : null}
    </div>
  );
}

export type Fact = [label: string, value: ReactNode];
export const Facts = ({ rows, className }: { rows: Fact[]; className: string }) => (
  <dl className={className}>
    {rows.map(([label, value]) => (
      <Fragment key={label}>
        <dt className="font-semibold">{label}</dt>
        <dd className="min-w-0 wrap-anywhere">{value}</dd>
      </Fragment>
    ))}
  </dl>
);
