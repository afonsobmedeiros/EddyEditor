import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  bundleIsolatedComponent,
  discoverReactComponents,
  extractPropsFromSource,
  matchMockRoute,
} from '../../plugins/eddy-plugin-react/server.mjs';

test('extractPropsFromSource parses TypeScript Props interface', () => {
  const src = `
    interface UserCardProps {
      name: string;
      age?: number;
      isActive: boolean;
    }
    export default function UserCard(props: UserCardProps) { return <div>{props.name}</div>; }
  `;
  const props = extractPropsFromSource(src);
  assert.equal(props.length, 3);
  assert.deepEqual(
    props.map((p) => [p.name, p.optional, typeof p.defaultValue]),
    [
      ['name', false, 'string'],
      ['age', true, 'number'],
      ['isActive', false, 'boolean'],
    ],
  );
});

test('matchMockRoute matches exact and :param paths', () => {
  const routes = [
    { method: 'GET', path: '/api/users', status: 200, body: [] },
    { method: 'GET', path: '/api/users/:id', status: 200, body: { id: 1 } },
  ];
  assert.equal(matchMockRoute(routes, 'GET', '/api/users')?.path, '/api/users');
  assert.equal(matchMockRoute(routes, 'GET', '/api/users/42')?.path, '/api/users/:id');
  assert.equal(matchMockRoute(routes, 'POST', '/api/users/42'), null);
});

test('bundleIsolatedComponent compiles standalone TSX without node_modules', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-react-test-'));
  try {
    const compFile = path.join(tmpDir, 'SampleCard.tsx');
    fs.writeFileSync(
      compFile,
      `
        interface SampleCardProps { title: string; active: boolean; }
        export default function SampleCard({ title, active }: SampleCardProps) {
          return <div className="card"><h2>{title}</h2><span>{active ? 'Active' : 'Idle'}</span></div>;
        }
      `,
      'utf8',
    );

    const found = discoverReactComponents(tmpDir);
    assert.equal(found.length, 1);
    assert.equal(found[0].name, 'SampleCard.tsx');

    const bundled = await bundleIsolatedComponent({
      absFile: compFile,
      workspaceRoot: tmpDir,
      propsObj: { title: 'Hello Eddy', active: true },
    });
    assert.equal(bundled.usedLocalReact, false);
    assert.ok(bundled.js.includes('Hello Eddy'), 'bundled JS should embed serialized props');
    assert.ok(bundled.js.includes('SampleCard'), 'bundled JS should include component function');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
