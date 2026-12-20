import * as primitives from '@tangle-network/ui/primitives'

// Read the optional export from the namespace so UI 11 ESM imports still load.
export const SharedProductMark: typeof primitives.ProductMark | undefined =
  Reflect.get(primitives, 'ProductMark')
