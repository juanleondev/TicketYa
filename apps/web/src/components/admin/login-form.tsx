"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { BrandedScreen } from "@/components/brand/branded-screen";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { signIn, signUp, useSession } from "@/lib/auth-client";
import { Field, Spinner } from "./common";

type Mode = "signin" | "signup";

export function LoginForm() {
  const router = useRouter();
  const session = useSession();
  const [mode, setMode] = useState<Mode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Right after signing out the closed session is still cached: going to /admin with it comes back
  // here with an empty form, so wait until a check succeeds.
  const signedIn = Boolean(session.data) && !session.isRefetching && !session.error;
  useEffect(() => {
    if (signedIn) router.replace("/admin");
  }, [signedIn, router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (mode === "signup" && password.length < 8) {
      setError("La contraseña debe tener al menos 8 caracteres.");
      return;
    }
    setPending(true);
    try {
      const result =
        mode === "signin"
          ? await signIn.email({ email, password })
          : await signUp.email({ email, password, name: name.trim() });
      if (result.error) {
        setError(
          mode === "signin"
            ? "Correo o contraseña incorrectos."
            : (result.error.message ?? "No se pudo crear la cuenta."),
        );
        return;
      }
      // The admin layout sends first-time owners on to /onboarding.
      router.replace("/admin");
    } catch {
      setError("No hay conexión con el servidor.");
    } finally {
      setPending(false);
    }
  }

  const signingUp = mode === "signup";

  return (
    <BrandedScreen>
      <Card className="shadow-sm">
        <CardHeader>
          <CardTitle className="text-xl">{signingUp ? "Crear cuenta" : "Iniciar sesión"}</CardTitle>
          <CardDescription>
            {signingUp
              ? "Crea la cuenta del dueño del negocio. Los vendedores no necesitan cuenta, usan un PIN."
              : "Ingresa al panel de administración de TicketYa."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-4" noValidate>
            {signingUp ? (
              <Field label="Nombre" htmlFor="name">
                <Input
                  id="name"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-11"
                />
              </Field>
            ) : null}
            <Field label="Correo electrónico" htmlFor="email">
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-11"
              />
            </Field>
            <Field label="Contraseña" htmlFor="password" hint={signingUp ? "Mínimo 8 caracteres." : undefined}>
              <Input
                id="password"
                type="password"
                autoComplete={signingUp ? "new-password" : "current-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11"
              />
            </Field>
            {error ? (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              className="h-11"
              disabled={pending || !email || !password || (signingUp && !name.trim())}
            >
              {pending ? <Spinner /> : null}
              {signingUp ? "Crear cuenta" : "Ingresar"}
            </Button>
            <Button
              type="button"
              variant="link"
              onClick={() => {
                setMode(signingUp ? "signin" : "signup");
                setError(null);
              }}
            >
              {signingUp ? "¿Ya tienes cuenta? Inicia sesión" : "¿Primera vez? Crea tu cuenta"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </BrandedScreen>
  );
}
