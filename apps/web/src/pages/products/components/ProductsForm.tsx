import React from "react";
import { Card, CardContent, CardHeader } from "../../../components/ui/Card";
import { Button } from "../../../components/ui/Button";

// Simple form field component (mirroring the one in ProductsPage)
function FormField({
  id,
  label,
  value,
  required = false,
  inputMode,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  required?: boolean;
  inputMode?: "decimal";
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="products-field">
      <label htmlFor={id}>
        {label}{required ? " *" : ""}
      </label>
      <input
        id={id}
        name={id}
        type="text"
        value={value}
        required={required}
        inputMode={inputMode}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span className="products-field-error" id={`${id}-error`}>{error}</span>}
    </div>
  );
}

export function ProductsForm({
  editingProductId,
  form,
  validationErrors,
  submitError,
  isSaving,
  canManage,
  onSubmit,
  updateForm,
  cancelEdit,
}: {
  editingProductId: string | null;
  form: any;
  validationErrors: Record<string, string | undefined>;
  submitError: string | null;
  isSaving: boolean;
  canManage: boolean;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  updateForm: (field: keyof typeof form, value: string) => void;
  cancelEdit: () => void;
}) {
  return (
    canManage && (
      <Card>
        <CardHeader title={editingProductId ? "Edit product" : "Add a product"} />
        <CardContent>
          <form className="products-form" onSubmit={onSubmit} noValidate>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField
                id="product-name"
                label="Name"
                value={form.name}
                required
                error={validationErrors.name}
                onChange={(value: string) => updateForm("name", value)}
              />
              <FormField
                id="product-sku"
                label="SKU"
                value={form.sku}
                required
                error={validationErrors.sku}
                onChange={(value: string) => updateForm("sku", value)}
              />
              <FormField
                id="product-unit-price"
                label="Unit price (₹)"
                value={form.unitPrice}
                required
                inputMode="decimal"
                error={validationErrors.unitPrice}
                onChange={(value: string) => updateForm("unitPrice", value)}
              />
              <FormField
                id="product-category"
                label="Category"
                value={form.category}
                onChange={(value: string) => updateForm("category", value)}
              />
              <FormField
                id="product-barcode"
                label="Barcode"
                value={form.barcode}
                onChange={(value: string) => updateForm("barcode", value)}
              />
              <FormField
                id="product-description"
                label="Description"
                value={form.description}
                onChange={(value: string) => updateForm("description", value)}
              />
            </div>
            {submitError && (
              <p className="products-error mt-2" role="alert">
                {submitError}
              </p>
            )}
            <div className="mt-4 flex space-x-2">
              <Button type="submit" isLoading={isSaving}>
                {editingProductId ? "Save changes" : "Create product"}
              </Button>
              {editingProductId && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSaving}
                  onClick={cancelEdit}
                >
                  Cancel edit
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    )
  );
}
