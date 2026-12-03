"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { BrandedScreen } from "@/components/brand/branded-screen";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { adminApi, apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { authClient, useSession } from "@/lib/auth-client";
import { Field, Spinner } from "./common";

function slugify(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  // Slugs are global in Better Auth, so a random suffix avoids collisions between businesses.
  return `${base || "negocio"}-${Math.random().toString(36).slice(2, 8)}`;
}

export function OnboardingForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useSession();
  const [businessName, setBusinessName] = useState("");
  const [ruc, setRuc] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!session.isPending && !session.data) router.replace("/login");
  }, [session.isPending, session.data, router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const name = businessName.trim();
    if (ruc.trim() && !/^\d{11}$/.test(ruc.trim())) {
      setError("El RUC debe tener 11 dígitos.");
      return;
    }
    setPending(true);
    try {
      // Reuse an organization created by an interrupted earlier attempt.
      const existing = await authClient.organization.list();
      const organizationId = existing.data?.[0]?.id;
      if (organizationId) {
        const active = await authClient.organization.setActive({ organizationId });
        if (active.error) throw new Error(active.error.message ?? "No se pudo activar la organización.");
      } else {
        const created = await authClient.organization.create({ name, slug: slugify(name) });
        if (created.error) throw new Error(created.error.message ?? "No se pudo crear la organización.");
      }
      await parseResponse(
        adminApi.api.v1.admin.onboarding.$post({
          json: {
            businessName: name,
            ruc: ruc.trim() || null,
            address: address.trim() || null,
            phone: phone.trim() || null,
          },
        }),
      );
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
      toast.success("Tu negocio está listo. Ya puedes configurar tu tienda.");
      router.replace("/admin");
    } catch (e) {
      if (apiErrorStatus(e) === 409) {
        router.replace("/admin");
        return;
      }
      setError(
        e instanceof Error && !(e instanceof TypeError) && apiErrorStatus(e) === undefined
          ? e.message
          : apiErrorMessage(e),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <BrandedScreen className="max-w-lg">
      <Card className="shadow-sm">
        <CardHeader>
          <CardTitle className="text-xl">Configura tu negocio</CardTitle>
          <CardDescription>
            Estos datos aparecen en tus notas de venta. Crearemos una tienda y una caja para empezar.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-4" noValidate>
            <Field label="Nombre del negocio" htmlFor="businessName">
              <Input
                id="businessName"
                required
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className="h-11"
              />
            </Field>
            <Field label="RUC (opcional)" htmlFor="ruc">
              <Input
                id="ruc"
                inputMode="numeric"
                maxLength={11}
                value={ruc}
                onChange={(e) => setRuc(e.target.value)}
                className="h-11"
              />
            </Field>
            <Field label="Dirección (opcional)" htmlFor="address">
              <Input
                id="address"
                autoComplete="street-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="h-11"
              />
            </Field>
            <Field label="Teléfono (opcional)" htmlFor="phone">
              <Input
                id="phone"
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="h-11"
              />
            </Field>
            {error ? (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            ) : null}
            <Button type="submit" size="lg" className="h-11" disabled={pending || !businessName.trim()}>
              {pending ? <Spinner /> : null}
              Crear negocio
            </Button>
          </form>
        </CardContent>
      </Card>
    </BrandedScreen>
  );
}
