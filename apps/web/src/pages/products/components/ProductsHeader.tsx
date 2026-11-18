import React from "react";

export function ProductsHeader() {
  return (
    <header className="products-header mb-6">
      <div>
        <h1 id="products-heading" className="text-2xl font-bold tracking-tight">
          Products
        </h1>
        <p className="text-gray-600">Manage the product catalogue for this organization.</p>
      </div>
    </header>
  );
}
