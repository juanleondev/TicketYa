import { expect, it } from "vitest";
import type { CartCustomer } from "./cart";
import { changeCustomer, forgetNames, rememberName } from "./customer-name";

const customer = (docNumber: string, name = "", docType: CartCustomer["docType"] = "dni"): CartCustomer => ({
  docType,
  docNumber,
  name,
});

it("drops a found name when the number changes, and keeps one typed by hand", () => {
  rememberName(customer("45678912"), "ANA RUIZ");
  const found = customer("45678912", "ANA RUIZ");
  expect(changeCustomer(found, customer("4567891", "ANA RUIZ"))).toEqual(customer("4567891"));
  expect(changeCustomer(found, customer("45678912", "ANA RUIZ", "ce"))).toEqual(customer("45678912", "", "ce"));
  // The same number.
  expect(changeCustomer(found, customer(" 45678912", "ANA RUIZ")).name).toBe("ANA RUIZ");
  expect(changeCustomer(customer("45678912", "Ana"), customer("4567891", "Ana")).name).toBe("Ana");
  // One that nobody has, or that was never asked.
  rememberName(customer("45678913"), null);
  for (const number of ["45678913", "45678914"]) {
    expect(changeCustomer(customer(number, "Ana"), customer("4567891", "Ana")).name).toBe("Ana");
  }
});

it("knows the names of the last numbers, until another register takes the page", () => {
  const found = customer("45678912", "ANA RUIZ");
  const isKnown = () => changeCustomer(found, customer("4567891", "ANA RUIZ")).name === "";
  rememberName(found, "ANA RUIZ");
  for (let number = 0; number < 199; number++) rememberName(customer(String(10_000_000 + number)), "OTRA PERSONA");
  expect(isKnown()).toBe(true);
  rememberName(customer("20000000"), "OTRA PERSONA");
  expect(isKnown()).toBe(false);
  rememberName(found, "ANA RUIZ");
  expect(isKnown()).toBe(true);
  forgetNames();
  expect(isKnown()).toBe(false);
});
