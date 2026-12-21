import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

describe("field errors", () => {
  it("are read with their control while it is invalid, after any description it already has", () => {
    render(
      <>
        <Field>
          <FieldLabel htmlFor="name">Name</FieldLabel>
          <Input id="name" aria-invalid aria-describedby="name-hint" />
          <p id="name-hint">Shown to everyone.</p>
          <FieldError>Enter a name</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor="notes">Notes</FieldLabel>
          <Textarea id="notes" aria-invalid />
          <FieldError>Too long</FieldError>
        </Field>
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription(
      "Shown to everyone. Enter a name",
    );
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveAccessibleDescription("Too long");
  });

  it("are not linked while the control is valid", () => {
    render(
      <Field>
        <FieldLabel htmlFor="name">Name</FieldLabel>
        <Input id="name" />
      </Field>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).not.toHaveAttribute("aria-describedby");
  });
});
