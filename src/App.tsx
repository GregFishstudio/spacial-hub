import { useState, type CSSProperties } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, Stars } from '@react-three/drei';
import type { SpatialNode as SpatialNodeType, NodeKind, LayoutMode } from './types';
import { SpatialNode } from './components/SpatialNode';

const PLACEHOLDER_IMG = (hue: number) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><rect width='200' height='200' fill='hsl(${hue},65%,50%)'/><circle cx='100' cy='100' r='55' fill='white' fill-opacity='0.25'/></svg>`
  )}`;

// Données de démonstration — utilisées si l'API File System Access n'est pas disponible
const DEMO_NODES: Map<string, SpatialNodeType> = (() => {
  const m = new Map<string, SpatialNodeType>();
  const add = (
    id: string, title: string, type: NodeKind, parentId: string | null,
    children: string[], pos: [number, number, number], depth: number, thumbnailUrl?: string
  ) => {
    m.set(id, { id, title, type, parentId, childrenIds: children, position: pos, depth, thumbnailUrl });
  };
  add('root',  'mon-projet',     'folder',  null,   ['f1','f2','f3','srv1'],         [0,0,0],        0);
  add('f1',    'src',            'folder',  'root', ['f1a','f1b','file1'],           [5,-3,0],       1);
  add('f2',    'public',         'folder',  'root', ['file2','img1','img2'],         [-5,-3,0],      1);
  add('f3',    'node_modules',   'folder',  'root', ['file4'],                       [0,-3,5],       1);
  add('srv1',  'server-main',    'machine', 'root', [],                              [0,-5.5,-5],    1);
  add('f1a',   'components',     'folder',  'f1',   ['file5','file6'],               [7.5,-6,2],     2);
  add('f1b',   'hooks',          'folder',  'f1',   ['file7'],                       [3,-6,-2],      2);
  add('file1', 'App.tsx',        'file',    'f1',   [],                              [5.5,-8.5,1],   2);
  add('file2', 'index.html',     'file',    'f2',   [],                              [-5,-5.5,2.5],  2);
  add('img1',  'logo.png',       'image',   'f2',   [],                              [-6.5,-5.5,0],  2, PLACEHOLDER_IMG(190));
  add('img2',  'banner.svg',     'image',   'f2',   [],                              [-3.5,-5.5,-2], 2, PLACEHOLDER_IMG(280));
  add('file4', 'react',          'folder',  'f3',   [],                              [0,-5.5,7],     2);
  add('file5', 'SpatialNode.tsx','file',    'f1a',  [],                              [8,-8.5,3],     3);
  add('file6', 'Canvas.tsx',     'file',    'f1a',  [],                              [7,-8.5,1],     3);
  add('file7', 'useFrame.ts',    'file',    'f1b',  [],                              [3,-8.5,-3],    3);
  return m;
})();

// Dossiers lourds/inutiles à ignorer pendant le scan — sinon un node_modules
// ou un .git peut contenir des dizaines de milliers d'entrées et bloquer le scan.
const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', 'dist', 'build', 'out',
  '.cache', '.venv', 'venv', '__pycache__', 'target', 'bin', 'obj',
  '.vscode', '.idea', 'coverage', '.turbo',
]);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif']);

// Plafonds : au-delà, Three.js commence à ramer (un mesh + un label par noeud,
// une texture par image).
const MAX_NODES = 600;
const MAX_IMAGES = 80;

const LAYOUT_LABELS: Record<LayoutMode, string> = {
  galaxy: 'Galaxie',
  grid: 'Grille',
  sphere: 'Sphère',
};

export default function App() {
  const [nodes, setNodes] = useState<Map<string, SpatialNodeType>>(new Map());
  const [rootId, setRootId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<SpatialNodeType | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('galaxy');
  const [faceCamera, setFaceCamera] = useState(true);

  const supportsFilePicker = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  const revokeThumbnails = (map: Map<string, SpatialNodeType>) => {
    map.forEach((n) => { if (n.thumbnailUrl?.startsWith('blob:')) URL.revokeObjectURL(n.thumbnailUrl); });
  };

  const handleOpenFolder = async () => {
    setError(null);
    setNotice(null);
    setSelectedNode(null);

    if (!supportsFilePicker) {
      setError('showDirectoryPicker non disponible dans ce navigateur. Ouvrez l\'app dans Chrome ou Edge.');
      return;
    }

    try {
      setIsScanning(true);
      setScanProgress(0);
      // @ts-ignore — File System Access API (Chrome 86+ / Edge 86+)
      const directoryHandle = await window.showDirectoryPicker({ mode: 'read' });

      const newNodes = new Map<string, SpatialNodeType>();
      const counter = { value: 0, images: 0 };

      const rootUUID = await scanDirectory(directoryHandle, null, newNodes, counter, (n) => setScanProgress(n));
      if (!rootUUID) throw new Error('Le scan n\'a renvoyé aucun noeud racine.');

      applyLayout(layoutMode, rootUUID, newNodes);

      if (counter.value >= MAX_NODES) {
        setNotice(`Dossier volumineux : affichage limité aux ${MAX_NODES} premiers éléments (node_modules/.git ignorés).`);
      }

      revokeThumbnails(nodes);
      setIsDemo(false);
      setNodes(newNodes);
      setRootId(rootUUID);
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name;
      const message = err instanceof Error ? err.message : String(err);
      if (name !== 'AbortError') {
        // AbortError = utilisateur a annulé → silencieux. Toute autre erreur est affichée.
        setError(`Erreur (${name ?? 'inconnue'}) : ${message}`);
        console.error('[SpatialHub] scan échoué :', err);
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handleLoadDemo = () => {
    setError(null);
    setNotice(null);
    setSelectedNode(null);
    revokeThumbnails(nodes);
    const demo = new Map(DEMO_NODES);
    applyLayout(layoutMode, 'root', demo);
    setIsDemo(true);
    setNodes(demo);
    setRootId('root');
  };

  const handleSelect = (node: SpatialNodeType) => {
    setSelectedNode(prev => (prev?.id === node.id ? null : node));
  };

  const handleLayoutChange = (mode: LayoutMode) => {
    setLayoutMode(mode);
    if (!rootId || nodes.size === 0) return;
    const updated = new Map(nodes);
    applyLayout(mode, rootId, updated);
    setNodes(updated);
  };

  // — Scan du système de fichiers —

  const scanDirectory = async (
    dirHandle: FileSystemDirectoryHandle,
    parentId: string | null,
    map: Map<string, SpatialNodeType>,
    counter: { value: number; images: number },
    onProgress: (count: number) => void
  ): Promise<string | null> => {
    if (counter.value >= MAX_NODES) return null;

    const id = crypto.randomUUID();
    const node: SpatialNodeType = {
      id, title: dirHandle.name, type: 'folder',
      parentId, childrenIds: [], position: [0, 0, 0], depth: 0,
    };
    map.set(id, node);
    counter.value++;
    if (counter.value % 15 === 0) onProgress(counter.value);
    if (parentId) map.get(parentId)?.childrenIds.push(id);

    for await (const entry of dirHandle.values()) {
      if (counter.value >= MAX_NODES) break;

      if (entry.kind === 'directory') {
        if (IGNORED_DIRS.has(entry.name)) continue;
        await scanDirectory(entry as FileSystemDirectoryHandle, id, map, counter, onProgress);
      } else {
        const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
        const isImage = IMAGE_EXTENSIONS.has(ext);
        const isMachine = !isImage && /^(machine|server|node|sensor|router|switch)\b/i.test(entry.name);

        let thumbnailUrl: string | undefined;
        if (isImage && counter.images < MAX_IMAGES) {
          try {
            const file = await (entry as FileSystemFileHandle).getFile();
            thumbnailUrl = URL.createObjectURL(file);
            counter.images++;
          } catch {
            // fichier illisible (verrouillé, permission) → fallback fichier normal
          }
        }

        const fileId = crypto.randomUUID();
        map.set(fileId, {
          id: fileId, title: entry.name,
          type: thumbnailUrl ? 'image' : isMachine ? 'machine' : 'file',
          parentId: id, childrenIds: [], position: [0, 0, 0], depth: 0,
          thumbnailUrl,
        });
        node.childrenIds.push(fileId);
        counter.value++;
        if (counter.value % 15 === 0) onProgress(counter.value);
      }
    }
    return id;
  };

  // — Dispositions spatiales —

  const applyLayout = (mode: LayoutMode, root: string, map: Map<string, SpatialNodeType>) => {
    if (mode === 'galaxy') applyGalaxyLayout(root, [0, 0, 0], 7, map, 0);
    else if (mode === 'grid') applyGridLayout(root, map);
    else applySphereLayout(root, map);
  };

  // Galaxie : cascade radiale, les dossiers et fichiers se dispersent en orbite à mesure qu'on descend
  const applyGalaxyLayout = (
    nodeId: string, center: [number, number, number], radius: number,
    map: Map<string, SpatialNodeType>, depth: number
  ) => {
    const node = map.get(nodeId);
    if (!node) return;
    node.position = [center[0], center[1], center[2]];
    node.depth = depth;

    const children = node.childrenIds;
    if (children.length === 0) return;
    const subFolders = children.filter(id => map.get(id)?.type === 'folder');
    const others = children.filter(id => map.get(id)?.type !== 'folder');

    const place = (ids: string[], r: number, dy: number) => {
      ids.forEach((childId, i) => {
        const angle = (i / ids.length) * Math.PI * 2;
        const pos: [number, number, number] = [
          center[0] + Math.cos(angle) * r, center[1] + dy, center[2] + Math.sin(angle) * r,
        ];
        applyGalaxyLayout(childId, pos, r * 0.55, map, depth + 1);
      });
    };
    if (subFolders.length > 0) place(subFolders, radius, -3);
    if (others.length > 0) place(others, radius * 0.65, -5.5);
  };

  // Grille : "classeur" — chaque niveau de profondeur devient un étage à plat, empilé verticalement
  const applyGridLayout = (root: string, map: Map<string, SpatialNodeType>) => {
    const byDepth = groupByDepth(root, map);
    byDepth.forEach((ids, depth) => {
      const cols = Math.ceil(Math.sqrt(ids.length));
      const spacing = 2.2;
      const y = -depth * 3.2;
      const offset = (cols - 1) / 2;
      ids.forEach((id, i) => {
        const row = Math.floor(i / cols);
        const col = i % cols;
        map.get(id)!.position = [(col - offset) * spacing, y, (row - offset) * spacing];
      });
    });
  };

  // Sphère : chaque niveau de profondeur forme une coquille sphérique (distribution de Fibonacci)
  const applySphereLayout = (root: string, map: Map<string, SpatialNodeType>) => {
    const byDepth = groupByDepth(root, map);
    byDepth.forEach((ids, depth) => {
      if (depth === 0) { map.get(ids[0])!.position = [0, 0, 0]; return; }
      const r = depth * 4.2;
      const count = ids.length;
      const golden = Math.PI * (3 - Math.sqrt(5));
      ids.forEach((id, i) => {
        const y = count > 1 ? 1 - (i / (count - 1)) * 2 : 0;
        const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = golden * i;
        map.get(id)!.position = [Math.cos(theta) * radiusAtY * r, y * r * 0.6, Math.sin(theta) * radiusAtY * r];
      });
    });
  };

  // Parcours en largeur regroupant les ids par profondeur, et met à jour node.depth au passage
  const groupByDepth = (root: string, map: Map<string, SpatialNodeType>): string[][] => {
    const byDepth: string[][] = [];
    const queue: Array<{ id: string; depth: number }> = [{ id: root, depth: 0 }];
    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      const n = map.get(id);
      if (!n) continue;
      n.depth = depth;
      (byDepth[depth] ??= []).push(id);
      n.childrenIds.forEach(cid => queue.push({ id: cid, depth: depth + 1 }));
    }
    return byDepth;
  };

  // — Stats —
  const totalFolders = Array.from(nodes.values()).filter(n => n.type === 'folder').length;
  const totalFiles = Array.from(nodes.values()).filter(n => n.type === 'file').length;
  const totalImages = Array.from(nodes.values()).filter(n => n.type === 'image').length;
  const totalMachines = Array.from(nodes.values()).filter(n => n.type === 'machine').length;

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#060b14', position: 'relative' }}>

      {/* Panneau de contrôle — haut gauche */}
      <div style={panelStyle}>
        <h2 style={{ margin: '0 0 4px 0', color: '#00bcd4', fontSize: 15, fontWeight: 700, letterSpacing: 2 }}>
          SPATIAL HUB
        </h2>
        <p style={{ fontSize: 11, margin: '0 0 14px 0', color: '#334455' }}>
          Moteur de supervision 3D — Local First
        </p>

        <button onClick={handleOpenFolder} disabled={isScanning} style={buttonStyle}>
          {isScanning ? `Scan en cours… (${scanProgress})` : supportsFilePicker ? 'Ouvrir un dossier' : 'API non disponible'}
        </button>

        <button onClick={handleLoadDemo} style={{ ...buttonStyle, marginTop: 6, background: 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50' }}>
          Charger une démo
        </button>

        {error && (
          <div style={{ marginTop: 10, padding: '8px 10px', background: 'rgba(255,50,50,0.12)', border: '1px solid #552222', borderRadius: 5, fontSize: 11, color: '#ff7777', lineHeight: 1.5 }}>
            {error}
          </div>
        )}

        {notice && (
          <div style={{ marginTop: 10, padding: '8px 10px', background: 'rgba(255,180,0,0.1)', border: '1px solid #554422', borderRadius: 5, fontSize: 11, color: '#ddaa44', lineHeight: 1.5 }}>
            {notice}
          </div>
        )}

        {nodes.size > 0 && (
          <div style={{ marginTop: 12, borderTop: '1px solid #1a2d45', paddingTop: 10 }}>
            {isDemo && <div style={{ fontSize: 10, color: '#445566', marginBottom: 6, letterSpacing: 1 }}>MODE DÉMO</div>}
            <Stat label="Dossiers" value={totalFolders} color="#00bcd4" />
            <Stat label="Fichiers" value={totalFiles} color="#8bc34a" />
            {totalImages > 0 && <Stat label="Images" value={totalImages} color="#e0a030" />}
            {totalMachines > 0 && <Stat label="Machines" value={totalMachines} color="#ff5722" />}
            <Stat label="Total" value={nodes.size} color="#556677" />

            <div style={{ marginTop: 12, borderTop: '1px solid #1a2d45', paddingTop: 10 }}>
              <div style={{ fontSize: 10, color: '#334455', marginBottom: 6, letterSpacing: 1 }}>DISPOSITION</div>
              <div style={{ display: 'flex', gap: 4 }}>
                {(Object.keys(LAYOUT_LABELS) as LayoutMode[]).map((mode) => (
                  <button key={mode} onClick={() => handleLayoutChange(mode)} style={layoutButtonStyle(layoutMode === mode)}>
                    {LAYOUT_LABELS[mode]}
                  </button>
                ))}
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 11, color: '#7799bb', cursor: 'pointer' }}>
                <input type="checkbox" checked={faceCamera} onChange={(e) => setFaceCamera(e.target.checked)} />
                Labels face caméra
              </label>
            </div>
          </div>
        )}

        {!rootId && (
          <div style={{ marginTop: 12, fontSize: 10, color: '#2a3d55', lineHeight: 1.8 }}>
            <div>Molette · zoom</div>
            <div>Clic gauche · orbite</div>
            <div>Clic noeud · détails</div>
          </div>
        )}
      </div>

      {/* Panneau d'info — haut droit */}
      {selectedNode && (
        <div style={{ ...panelStyle, left: 'auto', right: 20, minWidth: 200 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ color: '#00bcd4', fontWeight: 700, fontSize: 10, letterSpacing: 1.5 }}>NOEUD</span>
            <button onClick={() => setSelectedNode(null)} style={{ background: 'none', border: 'none', color: '#334455', cursor: 'pointer', fontSize: 18, padding: 0, lineHeight: 1 }}>×</button>
          </div>

          {selectedNode.type === 'image' && selectedNode.thumbnailUrl && (
            <img
              src={selectedNode.thumbnailUrl}
              alt={selectedNode.title}
              style={{ width: '100%', borderRadius: 5, marginBottom: 10, border: '1px solid #1a2d45' }}
            />
          )}

          <div style={{ fontSize: 14, color: '#c0d0e0', marginBottom: 8, wordBreak: 'break-all', fontWeight: 500 }}>
            {selectedNode.title}
          </div>
          <TypeBadge type={selectedNode.type} />
          <div style={{ marginTop: 10, fontSize: 11, color: '#445566', lineHeight: 1.8 }}>
            <div>Profondeur : <span style={{ color: '#7799bb' }}>{selectedNode.depth}</span></div>
            <div>Enfants directs : <span style={{ color: '#7799bb' }}>{selectedNode.childrenIds.length}</span></div>
          </div>
        </div>
      )}

      {/* Canvas 3D */}
      <Canvas camera={{ position: [0, 14, 22], fov: 55 }} onClick={() => setSelectedNode(null)}>
        <color attach="background" args={['#060b14']} />
        <fog attach="fog" args={['#060b14', 35, 90]} />
        <Stars radius={130} depth={60} count={5000} factor={4} saturation={0} fade speed={0.4} />

        <ambientLight intensity={0.25} />
        <pointLight position={[0, 25, 0]} intensity={1.5} color="#00bcd4" />
        <pointLight position={[20, 5, 10]} intensity={0.5} color="#224488" />
        <pointLight position={[-20, 5, -10]} intensity={0.4} color="#ff5722" />

        {Array.from(nodes.values()).map((node) => {
          const parentNode = node.parentId ? nodes.get(node.parentId) : null;
          return (
            <SpatialNode
              key={node.id}
              node={node}
              parentPosition={parentNode ? parentNode.position : null}
              isSelected={selectedNode?.id === node.id}
              faceCamera={faceCamera}
              onSelect={handleSelect}
            />
          );
        })}

        <OrbitControls enableDamping dampingFactor={0.06} minDistance={2} maxDistance={80} />
      </Canvas>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
      <span style={{ color: '#334455' }}>{label}</span>
      <span style={{ color, fontWeight: 700 }}>{value}</span>
    </div>
  );
}

function TypeBadge({ type }: { type: NodeKind }) {
  const cfg: Record<NodeKind, [string, string]> = {
    folder: ['DOSSIER', '#00bcd4'],
    file: ['FICHIER', '#8bc34a'],
    machine: ['MACHINE', '#ff5722'],
    image: ['IMAGE', '#e0a030'],
  };
  const [label, color] = cfg[type];
  return (
    <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 3, fontSize: 10, fontWeight: 700, letterSpacing: 1, background: color + '22', color, border: `1px solid ${color}55` }}>
      {label}
    </span>
  );
}

const panelStyle: CSSProperties = {
  position: 'absolute', top: 20, left: 20, zIndex: 10,
  background: 'rgba(4, 8, 16, 0.9)',
  padding: '16px 18px', borderRadius: 8, border: '1px solid #1a2d45',
  color: 'white', fontFamily: 'system-ui, sans-serif', minWidth: 210,
  backdropFilter: 'blur(10px)',
  maxHeight: '90vh', overflowY: 'auto',
};

const buttonStyle: CSSProperties = {
  background: 'linear-gradient(135deg, #005f70, #00bcd4)',
  border: 'none', padding: '9px 14px', color: 'white',
  fontWeight: 700, fontSize: 12, borderRadius: 5,
  cursor: 'pointer', width: '100%', letterSpacing: 0.5,
};

const layoutButtonStyle = (active: boolean): CSSProperties => ({
  flex: 1, padding: '6px 4px', fontSize: 10, fontWeight: 700, letterSpacing: 0.5,
  borderRadius: 4, cursor: 'pointer',
  background: active ? '#00bcd4' : 'rgba(255,255,255,0.04)',
  color: active ? '#04141a' : '#7799bb',
  border: active ? '1px solid #00bcd4' : '1px solid #1a2d45',
});
