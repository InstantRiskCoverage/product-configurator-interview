// src/collections/Locations.ts

import type { CollectionConfig } from "payload";
import { locationCatalogEndpoint } from "../endpoints/locationCatalog";
import { generalStatusField, titleField } from "./common";

export const Locations: CollectionConfig = {
  slug: "locations",
  admin: {
    useAsTitle: "title",
  },
  endpoints: [locationCatalogEndpoint],
  fields: [
    titleField,
    generalStatusField,
    {
      name: "organization",
      type: "relationship",
      relationTo: "organizations",
      required: true,
    },
    {
      name: "address",
      label: "Address of Location",
      type: "text",
      required: true,
    },
  ],
};
