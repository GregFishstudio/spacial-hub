import { useState, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, Stars } from '@react-three/drei';
import { Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { SpatialNode as SpatialNodeType, NodeKind, LayoutMode } from './types';
import { SpatialNode, NODE_COLORS } from './components/SpatialNode';

// Extensions dont le contenu texte peut être prévisualisé (lecture différée, sur sélection)
const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'json', 'md', 'txt', 'css', 'html', 'py', 'yml',
  'yaml', 'xml', 'csv', 'sh', 'ini', 'env', 'gitignore', 'toml', 'rs', 'go',
]);

function isTextLike(title: string): boolean {
  const ext = title.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.has(ext);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  const units = ['Ko', 'Mo', 'Go'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toFixed(1)} ${units[i]}`;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('fr-FR', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Remonte la chaîne des parents (inclus) — utilisé pour garder le contexte visible en mode isolé
function getAncestorIds(id: string, map: Map<string, SpatialNodeType>): Set<string> {
  const ids = new Set<string>();
  let cur = map.get(id) ?? null;
  while (cur) {
    ids.add(cur.id);
    cur = cur.parentId ? (map.get(cur.parentId) ?? null) : null;
  }
  return ids;
}

// Parcourt toute la sous-arborescence (inclus) — utilisé pour l'isolement de branche et le zoom caméra
function getDescendantIds(id: string, map: Map<string, SpatialNodeType>): Set<string> {
  const ids = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (ids.has(cur)) continue;
    ids.add(cur);
    map.get(cur)?.childrenIds.forEach((c) => stack.push(c));
  }
  return ids;
}

// Construit le fil d'Ariane "racine / … / noeud" — utilisé par le HUD 2D pour que l'utilisateur
// n'ait jamais à déchiffrer sa position dans l'arborescence depuis la seule scène 3D.
function getBreadcrumb(id: string, map: Map<string, SpatialNodeType>): string {
  const parts: string[] = [];
  let cur = map.get(id) ?? null;
  while (cur) {
    parts.unshift(cur.title);
    cur = cur.parentId ? (map.get(cur.parentId) ?? null) : null;
  }
  return parts.join(' / ');
}

interface CameraGoal { center: [number, number, number]; radius: number }

// Anime la caméra + la cible d'OrbitControls vers la branche isolée (ou vue d'ensemble si aucune).
// Ne pilote la caméra que le temps du vol vers la cible — sinon elle lutterait en permanence
// contre l'orbite manuelle de l'utilisateur.
function CameraRig({ goal, controlsRef }: { goal: CameraGoal; controlsRef: React.RefObject<OrbitControlsImpl | null> }) {
  const { camera } = useThree();
  const animatingRef = useRef(false);
  useEffect(() => { animatingRef.current = true; }, [goal]);
  useFrame(() => {
    if (!animatingRef.current) return;
    const controls = controlsRef.current;
    if (!controls) return;
    const distance = goal.radius * 2.2 + 4;
    const dir = new Vector3(0.35, 0.55, 1).normalize().multiplyScalar(distance);
    const goalPos = new Vector3(...goal.center).add(dir);
    camera.position.lerp(goalPos, 0.06);
    controls.target.lerp(new Vector3(...goal.center), 0.08);
    controls.update();
    if (camera.position.distanceTo(goalPos) < 0.15) animatingRef.current = false;
  });
  return null;
}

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
    const isFile = type === 'file' || type === 'image';
    m.set(id, {
      id, title, type, parentId, childrenIds: children, position: pos, depth, thumbnailUrl,
      size: isFile ? 800 + (id.charCodeAt(0) * 977) % 400_000 : 0,
      lastModified: isFile ? Date.now() - ((id.charCodeAt(0) * 86_400_000 * 3) % (86_400_000 * 60)) : undefined,
      fileCount: type === 'folder' ? 0 : undefined,
    });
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

  // Agrège taille/nombre de fichiers des dossiers, feuilles vers la racine
  const computeAggregates = (id: string): { size: number; fileCount: number } => {
    const node = m.get(id)!;
    if (node.type !== 'folder') return { size: node.size ?? 0, fileCount: 1 };
    let size = 0, fileCount = 0;
    node.childrenIds.forEach((cid) => {
      const agg = computeAggregates(cid);
      size += agg.size;
      fileCount += agg.fileCount;
    });
    node.size = size;
    node.fileCount = fileCount;
    return { size, fileCount };
  };
  computeAggregates('root');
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
  const [isolatedId, setIsolatedId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = useState(false);
  // Dossiers "ouverts" — leurs enfants ne sont rendus que s'ils figurent ici (divulgation progressive)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [imageModalNode, setImageModalNode] = useState<SpatialNodeType | null>(null);
  // Noeud survolé — piloté depuis la scène 3D, utilisé pour le HUD 2D et le fil lumineux du chemin
  const [hoveredNode, setHoveredNode] = useState<SpatialNodeType | null>(null);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);

  const supportsFilePicker = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  // Aperçu texte différé — lu seulement quand on sélectionne un fichier texte réel (pas en mode démo)
  useEffect(() => {
    setFilePreview(null);
    if (!selectedNode || selectedNode.type === 'image' || !selectedNode.handle || !isTextLike(selectedNode.title)) return;
    setFilePreviewLoading(true);
    selectedNode.handle.getFile()
      .then((file) => file.text())
      .then((text) => setFilePreview(text.slice(0, 3000)))
      .catch(() => setFilePreview(null))
      .finally(() => setFilePreviewLoading(false));
  }, [selectedNode]);

  const handleOpenFile = async () => {
    if (!selectedNode?.handle) return;
    try {
      const file = await selectedNode.handle.getFile();
      const imgUrl = URL.createObjectURL(file);

      if (selectedNode.type === 'image') {
        // Page minimale — l'image tient toujours dans l'écran (object-fit: contain), jamais recadrée
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${selectedNode.title}</title>
<style>html,body{margin:0;height:100%;background:#060b14;display:flex;align-items:center;justify-content:center}
img{max-width:100vw;max-height:100vh;object-fit:contain}</style></head>
<body><img src="${imgUrl}" alt="${selectedNode.title}"></body></html>`;
        const pageUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        window.open(pageUrl, '_blank');
        setTimeout(() => { URL.revokeObjectURL(pageUrl); URL.revokeObjectURL(imgUrl); }, 60_000);
      } else {
        window.open(imgUrl, '_blank');
        setTimeout(() => URL.revokeObjectURL(imgUrl), 60_000);
      }
    } catch {
      setError('Impossible d\'ouvrir ce fichier.');
    }
  };

  const toggleIsolate = (id: string) => {
    setIsolatedId((prev) => (prev === id ? null : id));
  };

  const handleToggleExpand = (node: SpatialNodeType) => {
    if (node.type !== 'folder') return;
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };

  // Divulgation progressive : un noeud n'est visible que si tous ses ancêtres (jusqu'à la racine)
  // sont "ouverts" — évite de rendre des milliers d'enfants d'un coup dans les dossiers volumineux.
  const visibleIds = useMemo(() => {
    if (isolatedId && nodes.has(isolatedId)) {
      return new Set([...getAncestorIds(isolatedId, nodes), ...getDescendantIds(isolatedId, nodes)]);
    }
    if (!rootId) return null;
    const visible = new Set<string>();
    const queue: string[] = [rootId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visible.has(id)) continue;
      visible.add(id);
      const node = nodes.get(id);
      if (node && node.type === 'folder' && expandedIds.has(id)) {
        node.childrenIds.forEach((c) => queue.push(c));
      }
    }
    return visible;
  }, [isolatedId, nodes, rootId, expandedIds]);

  // Le "noeud actif" pilote le fil lumineux du chemin : la sélection (clic) prime sur le survol.
  const activeNode = selectedNode ?? hoveredNode;

  // Ids "en relation" avec le noeud actif (lui-même + ancêtres + descendants) — sert à
  // atténuer les lignes de connexion et noeuds non liés pour renforcer la hiérarchie visuelle.
  const relatedIds = useMemo(() => {
    if (!activeNode) return null;
    return new Set([...getAncestorIds(activeNode.id, nodes), ...getDescendantIds(activeNode.id, nodes)]);
  }, [activeNode, nodes]);

  const cameraGoal: CameraGoal = useMemo(() => {
    if (!isolatedId || !nodes.has(isolatedId)) return { center: [0, 0, 0], radius: 12 };
    const ids = getDescendantIds(isolatedId, nodes);
    const pts = Array.from(ids).map((id) => nodes.get(id)!.position);
    const center = pts.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]).map((v) => v / pts.length) as [number, number, number];
    const radius = pts.reduce((max, p) => Math.max(max, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])), 1);
    return { center, radius };
  }, [isolatedId, nodes]);

  const revokeThumbnails = (map: Map<string, SpatialNodeType>) => {
    map.forEach((n) => { if (n.thumbnailUrl?.startsWith('blob:')) URL.revokeObjectURL(n.thumbnailUrl); });
  };

  const handleOpenFolder = async () => {
    setError(null);
    setNotice(null);
    setSelectedNode(null);
    setIsolatedId(null);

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
      setExpandedIds(new Set([rootUUID]));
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
    setIsolatedId(null);
    revokeThumbnails(nodes);
    const demo = new Map(DEMO_NODES);
    applyLayout(layoutMode, 'root', demo);
    setIsDemo(true);
    setNodes(demo);
    setRootId('root');
    setExpandedIds(new Set(['root']));
  };

  // Un clic sur un dossier le sélectionne ET bascule son état ouvert/fermé — un second
  // clic referme donc ce qu'un premier clic a ouvert (plus de dossiers bloqués "toujours ouverts").
  const handleSelect = (node: SpatialNodeType) => {
    if (node.type === 'folder') {
      setSelectedNode(node);
      handleToggleExpand(node);
      return;
    }
    setSelectedNode((prev) => (prev?.id === node.id ? null : node));
    if (node.type === 'image') {
      setImageModalNode(node);
    }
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
      size: 0, fileCount: 0,
    };
    map.set(id, node);
    counter.value++;
    if (counter.value % 15 === 0) onProgress(counter.value);
    if (parentId) map.get(parentId)?.childrenIds.push(id);

    for await (const entry of dirHandle.values()) {
      if (counter.value >= MAX_NODES) break;

      if (entry.kind === 'directory') {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const childId = await scanDirectory(entry as FileSystemDirectoryHandle, id, map, counter, onProgress);
        const childNode = childId ? map.get(childId) : null;
        if (childNode) {
          node.size = (node.size ?? 0) + (childNode.size ?? 0);
          node.fileCount = (node.fileCount ?? 0) + (childNode.fileCount ?? 0);
        }
      } else {
        const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
        const isImage = IMAGE_EXTENSIONS.has(ext);
        const isMachine = !isImage && /^(machine|server|node|sensor|router|switch)\b/i.test(entry.name);
        const fileHandle = entry as FileSystemFileHandle;

        let thumbnailUrl: string | undefined;
        let fileSize = 0;
        let fileLastModified: number | undefined;
        try {
          const file = await fileHandle.getFile();
          fileSize = file.size;
          fileLastModified = file.lastModified;
          if (isImage && counter.images < MAX_IMAGES) {
            thumbnailUrl = URL.createObjectURL(file);
            counter.images++;
          }
        } catch {
          // fichier illisible (verrouillé, permission) → métadonnées absentes, fallback fichier normal
        }

        // Le type suit l'extension, pas la réussite de la vignette — au-delà de MAX_IMAGES
        // (ou si le fichier est momentanément illisible), une image doit rester une image,
        // simplement affichée sans thumbnail, plutôt que de retomber en fichier générique.
        const fileId = crypto.randomUUID();
        map.set(fileId, {
          id: fileId, title: entry.name,
          type: isImage ? 'image' : isMachine ? 'machine' : 'file',
          parentId: id, childrenIds: [], position: [0, 0, 0], depth: 0,
          thumbnailUrl, size: fileSize, lastModified: fileLastModified, handle: fileHandle,
        });
        node.childrenIds.push(fileId);
        node.size = (node.size ?? 0) + fileSize;
        node.fileCount = (node.fileCount ?? 0) + 1;
        counter.value++;
        if (counter.value % 15 === 0) onProgress(counter.value);
      }
    }
    return id;
  };

  // — Dispositions spatiales —

  const applyLayout = (mode: LayoutMode, root: string, map: Map<string, SpatialNodeType>) => {
    if (mode === 'galaxy') applyGalaxyLayout(root, [0, 0, 0], 11, map, 0);
    else if (mode === 'grid') applyGridLayout(root, map);
    else applySphereLayout(root, map);
  };

  // Espacement minimal entre deux noeuds voisins sur un même anneau — la 3D n'a d'intérêt que si
  // l'espace est réellement utilisé : mieux vaut orbiter/zoomer pour explorer qu'avoir tout collé.
  const RING_SPACING_FACTOR = 1.7;
  // Anneau des fichiers/images : plus serré que celui des sous-dossiers (regroupés visuellement
  // sous leur dossier) mais jamais collé — juste assez pour rester un ensemble lisible.
  const FILE_RING_SPACING_FACTOR = 0.95;

  // Galaxie : cascade radiale, les dossiers et fichiers se dispersent en orbite à mesure qu'on descend.
  // Le rayon de chaque anneau grandit avec le nombre d'enfants pour garantir un espacement minimal.
  const applyGalaxyLayout = (
    nodeId: string, center: [number, number, number], baseRadius: number,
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

    const place = (ids: string[], dy: number, spacingFactor: number, radiusMultiplier: number) => {
      if (ids.length === 0) return;
      const r = Math.max(baseRadius * radiusMultiplier, ids.length * spacingFactor);
      ids.forEach((childId, i) => {
        const angle = (i / ids.length) * Math.PI * 2;
        const pos: [number, number, number] = [
          center[0] + Math.cos(angle) * r, center[1] + dy, center[2] + Math.sin(angle) * r,
        ];
        applyGalaxyLayout(childId, pos, Math.max(4.5, r * 0.62), map, depth + 1);
      });
    };
    place(subFolders, -5.5, RING_SPACING_FACTOR, 1);
    place(others, -7.5, FILE_RING_SPACING_FACTOR, 0.7);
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

  // Sphère : chaque niveau de profondeur forme une coquille sphérique (distribution de Fibonacci).
  // Le rayon de la coquille grandit avec le nombre de noeuds pour garantir un espacement minimal.
  const applySphereLayout = (root: string, map: Map<string, SpatialNodeType>) => {
    const byDepth = groupByDepth(root, map);
    byDepth.forEach((ids, depth) => {
      if (depth === 0) { map.get(ids[0])!.position = [0, 0, 0]; return; }
      const count = ids.length;
      const r = Math.max(depth * 4.2, count * RING_SPACING_FACTOR);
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
            </div>

            <Legend />

            {isolatedId && (
              <button onClick={() => setIsolatedId(null)} style={{ ...buttonStyle, marginTop: 12, background: 'rgba(255,180,0,0.15)', border: '1px solid #554422', color: '#ddaa44' }}>
                Réinitialiser la vue
              </button>
            )}
          </div>
        )}

        {!rootId && (
          <div style={{ marginTop: 12, fontSize: 10, color: '#2a3d55', lineHeight: 1.8 }}>
            <div>Molette · zoom</div>
            <div>Clic gauche · orbite</div>
            <div>Clic fichier · détails</div>
            <div>Clic dossier · ouvrir/fermer</div>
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
            <div
              onClick={() => setImageModalNode(selectedNode)}
              style={{ width: '100%', height: 160, marginBottom: 10, borderRadius: 5, border: '1px solid #1a2d45', background: '#04080f', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', cursor: 'zoom-in' }}
            >
              <img
                src={selectedNode.thumbnailUrl}
                alt={selectedNode.title}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
              />
            </div>
          )}

          <div style={{ fontSize: 14, color: '#c0d0e0', marginBottom: 8, wordBreak: 'break-all', fontWeight: 500 }}>
            {selectedNode.title}
          </div>
          <TypeBadge type={selectedNode.type} />
          <div style={{ marginTop: 10, fontSize: 11, color: '#445566', lineHeight: 1.8 }}>
            <div>Profondeur : <span style={{ color: '#7799bb' }}>{selectedNode.depth}</span></div>
            <div>Enfants directs : <span style={{ color: '#7799bb' }}>{selectedNode.childrenIds.length}</span></div>
            {selectedNode.type === 'folder' && (
              <>
                <div>Fichiers (total) : <span style={{ color: '#7799bb' }}>{selectedNode.fileCount ?? 0}</span></div>
                <div>Taille (total) : <span style={{ color: '#7799bb' }}>{formatBytes(selectedNode.size ?? 0)}</span></div>
              </>
            )}
            {selectedNode.type !== 'folder' && (
              <>
                <div>Taille : <span style={{ color: '#7799bb' }}>{formatBytes(selectedNode.size ?? 0)}</span></div>
                {selectedNode.lastModified && (
                  <div>Modifié : <span style={{ color: '#7799bb' }}>{formatDate(selectedNode.lastModified)}</span></div>
                )}
              </>
            )}
          </div>

          {selectedNode.type === 'folder' && selectedNode.childrenIds.length > 0 && (
            <button onClick={() => handleToggleExpand(selectedNode)} style={{ ...buttonStyle, marginTop: 10, background: expandedIds.has(selectedNode.id) ? 'rgba(0,188,212,0.25)' : 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50' }}>
              {expandedIds.has(selectedNode.id) ? 'Fermer le dossier' : 'Ouvrir le dossier'}
            </button>
          )}

          {selectedNode.type === 'folder' && (
            <button onClick={() => toggleIsolate(selectedNode.id)} style={{ ...buttonStyle, marginTop: 8, background: isolatedId === selectedNode.id ? 'rgba(0,188,212,0.25)' : 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50' }}>
              {isolatedId === selectedNode.id ? 'Quitter l\'isolement' : 'Isoler cette branche'}
            </button>
          )}

          {selectedNode.handle && (
            <button onClick={handleOpenFile} style={{ ...buttonStyle, marginTop: 8, background: 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50' }}>
              Ouvrir le fichier
            </button>
          )}

          {selectedNode.type === 'file' && selectedNode.handle && isTextLike(selectedNode.title) && (
            <div style={{ marginTop: 10, borderTop: '1px solid #1a2d45', paddingTop: 10 }}>
              <div style={{ fontSize: 10, color: '#334455', marginBottom: 6, letterSpacing: 1 }}>APERÇU</div>
              {filePreviewLoading ? (
                <div style={{ fontSize: 11, color: '#445566' }}>Lecture…</div>
              ) : filePreview ? (
                <pre style={{ fontSize: 10, color: '#7799bb', maxHeight: 180, overflow: 'auto', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                  {filePreview}
                </pre>
              ) : (
                <div style={{ fontSize: 11, color: '#445566' }}>Aperçu indisponible.</div>
              )}
            </div>
          )}
          {isDemo && selectedNode.type === 'file' && isTextLike(selectedNode.title) && (
            <div style={{ marginTop: 10, fontSize: 11, color: '#445566' }}>Aperçu indisponible en mode démo.</div>
          )}
        </div>
      )}

      {/* Canvas 3D */}
      <Canvas camera={{ position: [0, 14, 22], fov: 55 }} onPointerMissed={() => setSelectedNode(null)}>
        <color attach="background" args={['#060b14']} />
        <fog attach="fog" args={['#060b14', 35, 90]} />
        <Stars radius={130} depth={60} count={5000} factor={4} saturation={0} fade speed={0.4} />

        <ambientLight intensity={0.25} />
        <pointLight position={[0, 25, 0]} intensity={1.5} color="#00bcd4" />
        <pointLight position={[20, 5, 10]} intensity={0.5} color="#224488" />
        <pointLight position={[-20, 5, -10]} intensity={0.4} color="#ff5722" />

        {Array.from(nodes.values())
          .filter((node) => !visibleIds || visibleIds.has(node.id))
          .map((node) => {
            const parentNode = node.parentId ? nodes.get(node.parentId) : null;
            return (
              <SpatialNode
                key={node.id}
                node={node}
                parentPosition={parentNode ? parentNode.position : null}
                isSelected={selectedNode?.id === node.id}
                isHovered={hoveredNode?.id === node.id}
                isExpanded={expandedIds.has(node.id)}
                isPathActive={!!activeNode}
                isRelated={!relatedIds || relatedIds.has(node.id)}
                onSelect={handleSelect}
                onHover={setHoveredNode}
              />
            );
          })}

        <CameraRig goal={cameraGoal} controlsRef={controlsRef} />
        <OrbitControls ref={controlsRef} enableDamping dampingFactor={0.06} minDistance={2} maxDistance={80} />
      </Canvas>

      {/* Prévisualisation image — carte compacte, pas de plein écran : on garde le contexte 3D visible */}
      {imageModalNode?.thumbnailUrl && (
        <div
          onClick={() => setImageModalNode(null)}
          style={{
            position: 'absolute', inset: 0, zIndex: 20,
            background: 'rgba(4, 8, 16, 0.55)', backdropFilter: 'blur(3px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(90vw, 460px)', background: '#070d18', border: '1px solid #1a2d45',
              borderRadius: 10, padding: 16, boxShadow: '0 12px 50px rgba(0,0,0,0.55)',
              position: 'relative', cursor: 'default',
            }}
          >
            <img
              src={imageModalNode.thumbnailUrl}
              alt={imageModalNode.title}
              style={{ width: '100%', maxHeight: 340, objectFit: 'contain', borderRadius: 6, background: '#04080f' }}
            />
            <div style={{ marginTop: 10, color: '#c0d0e0', fontSize: 13, fontWeight: 600, wordBreak: 'break-all' }}>{imageModalNode.title}</div>
            <button
              onClick={() => setImageModalNode(null)}
              style={{ position: 'absolute', top: 8, right: 10, background: 'none', border: 'none', color: '#7799bb', fontSize: 22, cursor: 'pointer', lineHeight: 1 }}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* HUD 2D — nom + chemin complet du noeud survolé/sélectionné, lisible sans avoir à
          scruter la scène 3D. pointerEvents:none pour ne jamais bloquer l'interaction canvas. */}
      {activeNode && (
        <div style={hudStyle}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: NODE_COLORS[activeNode.type], flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 20, fontWeight: 800, color: '#ffffff', letterSpacing: 0.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {activeNode.title}
            </div>
            <div style={{ fontSize: 12, color: '#7fa8c9', marginTop: 2, letterSpacing: 0.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {getBreadcrumb(activeNode.id, nodes)}
            </div>
          </div>
        </div>
      )}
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

const LEGEND_LABELS: Record<NodeKind, string> = {
  folder: 'Dossier',
  file: 'Fichier',
  image: 'Image',
  machine: 'Machine',
};

function Legend() {
  return (
    <div style={{ marginTop: 12, borderTop: '1px solid #1a2d45', paddingTop: 10 }}>
      <div style={{ fontSize: 10, color: '#334455', marginBottom: 6, letterSpacing: 1 }}>LÉGENDE</div>
      {(Object.keys(LEGEND_LABELS) as NodeKind[]).map((kind) => (
        <div key={kind} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3, fontSize: 11, color: '#7799bb' }}>
          <span style={{ width: 9, height: 9, borderRadius: 2, background: NODE_COLORS[kind], display: 'inline-block' }} />
          {LEGEND_LABELS[kind]}
        </div>
      ))}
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

const hudStyle: CSSProperties = {
  position: 'absolute', left: '50%', bottom: 24, transform: 'translateX(-50%)', zIndex: 15,
  display: 'flex', alignItems: 'center', gap: 12,
  background: 'rgba(5, 10, 20, 0.88)', border: '1px solid #1a2d45', borderRadius: 10,
  padding: '12px 22px', backdropFilter: 'blur(10px)', pointerEvents: 'none',
  maxWidth: '80vw', boxShadow: '0 4px 24px rgba(0,0,0,0.4)', fontFamily: 'system-ui, sans-serif',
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
