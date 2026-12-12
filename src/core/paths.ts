import { join } from 'node:path';

export function layout(root: string) {
  return {
    root,
    libraries: join(root, 'libraries'),
    assets: join(root, 'assets'),
    versions: join(root, 'versions'),
    instances: join(root, 'instances'),
    runtimes: join(root, 'runtimes'),
  };
}
