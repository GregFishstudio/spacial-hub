import { useState, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, Stars } from '@react-three/drei';
import { EffectComposer, DepthOfField } from '@react-three/postprocessing';
import { Vector3 } from 'three';
import type { Group } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { DepthOfFieldEffect } from 'postprocessing';
import type { SpatialNode as SpatialNodeType, NodeKind } from './types';
import { PlanetNode, PlanetRefsContext, RepulsionOffsetsContext, OrbitRepulsion, NODE_COLORS, planetRadius } from './components/SpatialNode';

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

// Remonte la chaîne des parents (inclus) — utilisé pour le fil d'Ariane et la mise en relation
function getAncestorIds(id: string, map: Map<string, SpatialNodeType>): Set<string> {
  const ids = new Set<string>();
  let cur = map.get(id) ?? null;
  while (cur) {
    ids.add(cur.id);
    cur = cur.parentId ? (map.get(cur.parentId) ?? null) : null;
  }
  return ids;
}

// Parcourt toute la sous-arborescence (inclus) — utilisé pour la mise en relation du chemin actif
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

// Construit le fil d'Ariane "racine / … / noeud" — utilisé par le HUD 2D et la liste terminale
// pour que l'utilisateur n'ait jamais à déchiffrer sa position depuis la seule scène 3D.
function getBreadcrumb(id: string, map: Map<string, SpatialNodeType>): string {
  const parts: string[] = [];
  let cur = map.get(id) ?? null;
  while (cur) {
    parts.unshift(cur.title);
    cur = cur.parentId ? (map.get(cur.parentId) ?? null) : null;
  }
  return parts.join(' / ');
}

// Chaîne des ancêtres (racine → noeud, inclus) — utilisé pour le fil d'Ariane cliquable de la
// barre latérale et pour garantir que toute la branche menant à une cible est dépliée avant
// que la caméra ne tente de la rejoindre (sinon la planète visée n'existe pas encore en 3D).
function getAncestorChain(id: string, map: Map<string, SpatialNodeType>): SpatialNodeType[] {
  const chain: SpatialNodeType[] = [];
  let cur = map.get(id) ?? null;
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentId ? (map.get(cur.parentId) ?? null) : null;
  }
  return chain;
}

// Parcours en largeur assignant la profondeur de chaque noeud — utilisé pour l'affichage
// ("Profondeur : n" dans le panneau d'info) ; la scène 3D, elle, se moque de node.depth,
// la profondeur y est simplement portée par la récursion des planètes.
function assignDepths(rootId: string, map: Map<string, SpatialNodeType>) {
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    const n = map.get(id);
    if (!n) continue;
    n.depth = depth;
    n.childrenIds.forEach((c) => queue.push({ id: c, depth: depth + 1 }));
  }
}

// Anime la caméra + la cible d'OrbitControls vers la position MONDE réelle de la planète active —
// puisque les planètes orbitent en continu, la caméra doit suivre une cible mobile, pas un point
// fixe calculé une fois. Ne force jamais la caméra hors des mains de l'utilisateur : elle se
// contente de dériver doucement vers la cible à chaque frame tant qu'un noeud est sélectionné.
function CameraTravel({ targetId, planetRefs, controlsRef, targetRadius }: {
  targetId: string | null;
  planetRefs: Map<string, Group>;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  targetRadius: number;
}) {
  const { camera } = useThree();
  const worldPos = useMemo(() => new Vector3(), []);
  useFrame(() => {
    const controls = controlsRef.current;
    if (!controls || !targetId) return;
    const obj = planetRefs.get(targetId);
    if (!obj) return;
    obj.getWorldPosition(worldPos);
    controls.target.lerp(worldPos, 0.07);
    const distance = targetRadius * 4.5 + 8;
    const dir = new Vector3(0.4, 0.5, 1).normalize().multiplyScalar(distance);
    const desired = worldPos.clone().add(dir);
    camera.position.lerp(desired, 0.045);
    controls.update();
  });
  return null;
}

// Garde la profondeur de champ mise au point sur la cible d'OrbitControls en permanence — le
// système qu'on regarde reste net, tout le reste (avant et arrière-plan) se floute doucement,
// ce qui vend la sensation de volume 3D bien plus qu'un simple brouillard de distance.
function DofFocusSync({ dofRef, controlsRef }: {
  dofRef: React.RefObject<DepthOfFieldEffect | null>;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  useFrame(() => {
    const dof = dofRef.current;
    const controls = controlsRef.current;
    if (!dof || !controls) return;
    dof.target = controls.target;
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
    children: string[], thumbnailUrl?: string
  ) => {
    const isFile = type === 'file' || type === 'image';
    m.set(id, {
      id, title, type, parentId, childrenIds: children, depth: 0, thumbnailUrl,
      size: isFile ? 800 + (id.charCodeAt(0) * 977) % 400_000 : 0,
      lastModified: isFile ? Date.now() - ((id.charCodeAt(0) * 86_400_000 * 3) % (86_400_000 * 60)) : undefined,
      fileCount: type === 'folder' ? 0 : undefined,
    });
  };
  add('root',  'mon-projet',     'folder',  null,   ['f1','f2','f3','srv1']);
  add('f1',    'src',            'folder',  'root', ['f1a','f1b','file1']);
  add('f2',    'public',         'folder',  'root', ['file2','img1','img2']);
  add('f3',    'node_modules',   'folder',  'root', ['file4']);
  add('srv1',  'server-main',    'machine', 'root', []);
  add('f1a',   'components',     'folder',  'f1',   ['file5','file6']);
  add('f1b',   'hooks',          'folder',  'f1',   ['file7']);
  add('file1', 'App.tsx',        'file',    'f1',   []);
  add('file2', 'index.html',     'file',    'f2',   []);
  add('img1',  'logo.png',       'image',   'f2',   [], PLACEHOLDER_IMG(190));
  add('img2',  'banner.svg',     'image',   'f2',   [], PLACEHOLDER_IMG(280));
  add('file4', 'react',          'folder',  'f3',   []);
  add('file5', 'SpatialNode.tsx','file',    'f1a',  []);
  add('file6', 'Canvas.tsx',     'file',    'f1a',  []);
  add('file7', 'useFrame.ts',    'file',    'f1b',  []);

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
  assignDepths('root', m);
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

// Plafonds : au-delà, Three.js commence à ramer (une sphère + un label par dossier/machine).
const MAX_NODES = 600;
const MAX_IMAGES = 80;

export default function App() {
  const [nodes, setNodes] = useState<Map<string, SpatialNodeType>>(new Map());
  const [rootId, setRootId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<SpatialNodeType | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = useState(false);
  // Planètes "ouvertes" — leurs sous-planètes n'orbitent que si elles figurent ici (divulgation progressive)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [imageModalNode, setImageModalNode] = useState<SpatialNodeType | null>(null);
  // Noeud survolé — piloté depuis la scène 3D, utilisé pour le HUD 2D et le fil lumineux du chemin
  const [hoveredNode, setHoveredNode] = useState<SpatialNodeType | null>(null);
  // Dossier-feuille "atterri" — déclenche la liste 2D terminale (aucune sous-planète à explorer)
  const [leafNode, setLeafNode] = useState<SpatialNodeType | null>(null);
  // État d'ouverture de l'arbre de la barre latérale — indépendant de expandedIds (orbites 3D) :
  // parcourir l'arbre ne doit pas, à lui seul, faire apparaître/disparaître des planètes.
  const [sidebarExpandedIds, setSidebarExpandedIds] = useState<Set<string>>(new Set());
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const dofRef = useRef<DepthOfFieldEffect | null>(null);
  const planetRefs = useRef<Map<string, Group>>(new Map()).current;
  const repulsionOffsets = useRef<Map<string, Vector3>>(new Map()).current;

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

  // Un clic sur une planète-dossier la sélectionne ET bascule son orbite ouverte/fermée — sauf si
  // elle ne contient que des fichiers (dossier-feuille) : elle atterrit alors sur la liste 2D
  // terminale plutôt que de tenter de faire orbiter des fichiers (zéro clutter 3D).
  const handleSelect = (node: SpatialNodeType) => {
    if (node.type === 'folder') {
      const hasOrbitable = node.childrenIds.some((id) => {
        const c = nodes.get(id);
        return c && (c.type === 'folder' || c.type === 'machine');
      });
      setSelectedNode(node);
      if (hasOrbitable) {
        setLeafNode(null);
        setExpandedIds((prev) => {
          const next = new Set(prev);
          if (next.has(node.id)) next.delete(node.id);
          else next.add(node.id);
          return next;
        });
      } else {
        setLeafNode(node);
      }
      return;
    }
    setSelectedNode((prev) => (prev?.id === node.id ? null : node));
  };

  // Téléportation depuis la barre latérale ou le fil d'Ariane — contrairement à handleSelect
  // (utilisé pour les clics directs sur une planète, qui bascule ouvert/fermé), une téléportation
  // ne referme jamais : elle garantit que toute la branche jusqu'à la cible est dépliée, sinon
  // la planète visée n'existerait pas encore en 3D et la caméra n'aurait rien à rejoindre.
  const teleportTo = (node: SpatialNodeType) => {
    setSelectedNode(node);
    setLeafNode(null);
    const ancestorFolderIds = [...getAncestorIds(node.id, nodes)].filter((id) => nodes.get(id)?.type === 'folder');
    setExpandedIds((prev) => new Set([...prev, ...ancestorFolderIds]));
    setSidebarExpandedIds((prev) => new Set([...prev, ...ancestorFolderIds]));
  };

  // Ouverture d'un fichier depuis la liste 2D terminale — les images s'ouvrent directement dans
  // la prévisualisation compacte, les autres fichiers alimentent le panneau de détail/aperçu texte.
  const openLeafFile = (file: SpatialNodeType) => {
    setSelectedNode(file);
    if (file.type === 'image') setImageModalNode(file);
  };

  // Le "noeud actif" pilote le fil lumineux du chemin et la caméra : la sélection (clic) prime
  // sur le simple survol.
  const activeNode = selectedNode ?? hoveredNode;

  // Ids "en relation" avec le noeud actif (lui-même + ancêtres + descendants) — sert à
  // atténuer les anneaux d'orbite et planètes non liés pour renforcer la hiérarchie visuelle.
  const relatedIds = useMemo(() => {
    if (!activeNode) return null;
    return new Set([...getAncestorIds(activeNode.id, nodes), ...getDescendantIds(activeNode.id, nodes)]);
  }, [activeNode, nodes]);

  const revokeThumbnails = (map: Map<string, SpatialNodeType>) => {
    map.forEach((n) => { if (n.thumbnailUrl?.startsWith('blob:')) URL.revokeObjectURL(n.thumbnailUrl); });
  };

  const resetViewState = () => {
    setSelectedNode(null);
    setHoveredNode(null);
    setLeafNode(null);
    setImageModalNode(null);
    planetRefs.clear();
  };

  const handleOpenFolder = async () => {
    setError(null);
    setNotice(null);
    resetViewState();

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

      assignDepths(rootUUID, newNodes);

      if (counter.value >= MAX_NODES) {
        setNotice(`Dossier volumineux : affichage limité aux ${MAX_NODES} premiers éléments (node_modules/.git ignorés).`);
      }

      revokeThumbnails(nodes);
      setIsDemo(false);
      setNodes(newNodes);
      setRootId(rootUUID);
      setExpandedIds(new Set([rootUUID]));
      setSidebarExpandedIds(new Set([rootUUID]));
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
    resetViewState();
    revokeThumbnails(nodes);
    const demo = new Map(DEMO_NODES);
    setIsDemo(true);
    setNodes(demo);
    setRootId('root');
    setExpandedIds(new Set(['root']));
    setSidebarExpandedIds(new Set(['root']));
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
      parentId, childrenIds: [], depth: 0,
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
          parentId: id, childrenIds: [], depth: 0,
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

  // — Stats —
  const totalFolders = Array.from(nodes.values()).filter(n => n.type === 'folder').length;
  const totalFiles = Array.from(nodes.values()).filter(n => n.type === 'file').length;
  const totalImages = Array.from(nodes.values()).filter(n => n.type === 'image').length;
  const totalMachines = Array.from(nodes.values()).filter(n => n.type === 'machine').length;

  const rootNode = rootId ? nodes.get(rootId) ?? null : null;
  const leafFiles = leafNode ? leafNode.childrenIds.map((id) => nodes.get(id)).filter((n): n is SpatialNodeType => !!n) : [];

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#060b14', position: 'relative' }}>

      {/* Barre latérale persistante — haut gauche : contrôles, fil d'Ariane, arbre de dossiers */}
      <div style={sidebarStyle}>
        <div style={{ padding: '16px 18px 12px' }}>
          <h2 style={{ margin: '0 0 4px 0', color: '#00bcd4', fontSize: 15, fontWeight: 700, letterSpacing: 2 }}>
            SPATIAL HUB
          </h2>
          <p style={{ fontSize: 11, margin: '0 0 14px 0', color: '#334455' }}>
            Système planétaire — Local First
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
              <Legend />
            </div>
          )}

          {!rootId && (
            <div style={{ marginTop: 12, fontSize: 10, color: '#2a3d55', lineHeight: 1.8 }}>
              <div>Molette · zoom</div>
              <div>Clic gauche · orbite caméra</div>
              <div>Clic planète · ouvrir/fermer</div>
              <div>Dossier sans sous-dossier · liste de fichiers</div>
            </div>
          )}
        </div>

        {/* Fil d'Ariane — chemin actif cliquable, pour revenir instantanément à un niveau parent */}
        {rootNode && (
          <div style={breadcrumbStyle}>
            {getAncestorChain((selectedNode ?? rootNode).id, nodes).map((n, i, arr) => (
              <span key={n.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {i > 0 && <span style={{ color: '#2a3d55' }}>›</span>}
                <span
                  onClick={() => teleportTo(n)}
                  style={{
                    cursor: 'pointer',
                    color: i === arr.length - 1 ? '#ffffff' : '#7fa8c9',
                    fontWeight: i === arr.length - 1 ? 700 : 500,
                  }}
                >
                  {n.title}
                </span>
              </span>
            ))}
          </div>
        )}

        {/* Arbre de dossiers — navigation rapide, indépendante de l'état d'ouverture 3D */}
        {rootNode && (
          <div style={treeScrollStyle}>
            <FolderTreeRow
              node={rootNode}
              nodes={nodes}
              depth={0}
              expanded={sidebarExpandedIds}
              onToggle={(id) => setSidebarExpandedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id); else next.add(id);
                return next;
              })}
              selectedId={selectedNode?.id ?? null}
              relatedIds={relatedIds}
              onSelect={teleportTo}
            />
          </div>
        )}
      </div>

      {/* Panneau d'info — haut droit (masqué pendant la liste 2D terminale, détail intégré à celle-ci) */}
      {selectedNode && !leafNode && (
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

          {selectedNode.handle && (
            <button onClick={handleOpenFile} style={{ ...buttonStyle, marginTop: 10, background: 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50' }}>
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

      {/* Canvas 3D — système planétaire */}
      <Canvas camera={{ position: [0, 16, 30], fov: 55 }} onPointerMissed={() => setSelectedNode(null)}>
        <color attach="background" args={['#060b14']} />
        <fog attach="fog" args={['#060b14', 40, 130]} />
        <Stars radius={160} depth={70} count={6000} factor={4} saturation={0} fade speed={0.4} />

        <ambientLight intensity={0.3} />
        <pointLight position={[0, 25, 0]} intensity={1.6} color="#00bcd4" />
        <pointLight position={[20, 5, 10]} intensity={0.5} color="#224488" />
        <pointLight position={[-20, 5, -10]} intensity={0.4} color="#ff5722" />

        {rootNode && (
          <PlanetRefsContext.Provider value={planetRefs}>
            <RepulsionOffsetsContext.Provider value={repulsionOffsets}>
              <PlanetNode
                node={rootNode}
                nodes={nodes}
                depth={0}
                orbitRadius={0}
                expandedIds={expandedIds}
                selectedId={selectedNode?.id ?? null}
                hoveredId={hoveredNode?.id ?? null}
                relatedIds={relatedIds}
                onSelect={handleSelect}
                onHover={setHoveredNode}
              />
              <OrbitRepulsion nodes={nodes} planetRefs={planetRefs} offsets={repulsionOffsets} />
            </RepulsionOffsetsContext.Provider>
            <CameraTravel
              targetId={selectedNode?.id ?? null}
              planetRefs={planetRefs}
              controlsRef={controlsRef}
              targetRadius={selectedNode ? planetRadius(selectedNode) : 3}
            />
          </PlanetRefsContext.Provider>
        )}

        <OrbitControls
          ref={controlsRef}
          enableDamping
          dampingFactor={0.06}
          minDistance={2}
          maxDistance={160}
          autoRotate={!selectedNode && !leafNode}
          autoRotateSpeed={0.35}
        />

        {/* Profondeur de champ — le système regardé reste net, avant/arrière-plan se floute
            très légèrement : un soupçon de volume 3D, jamais au détriment de la lisibilité
            des labels ni du champ étoilé (qui doit rester ponctuel, pas un bokeh géant). */}
        <EffectComposer multisampling={0}>
          <DepthOfField ref={dofRef} focalLength={0.01} bokehScale={1.6} height={720} />
        </EffectComposer>
        <DofFocusSync dofRef={dofRef} controlsRef={controlsRef} />
      </Canvas>

      {/* Prévisualisation image — carte compacte, pas de plein écran : on garde le contexte visible */}
      {imageModalNode?.thumbnailUrl && (
        <div
          onClick={() => setImageModalNode(null)}
          style={{
            position: 'absolute', inset: 0, zIndex: 25,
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

      {/* Liste 2D terminale — atterrissage sur un dossier-feuille (uniquement des fichiers) */}
      {leafNode && (
        <div
          onClick={() => setLeafNode(null)}
          style={{
            position: 'absolute', inset: 0, zIndex: 18,
            background: 'rgba(4, 8, 16, 0.82)', backdropFilter: 'blur(6px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(92vw, 860px)', maxHeight: '82vh', display: 'flex', flexDirection: 'column',
              background: '#070d18', border: '1px solid #1a2d45', borderRadius: 12,
              boxShadow: '0 20px 70px rgba(0,0,0,0.6)', overflow: 'hidden', fontFamily: 'system-ui, sans-serif',
            }}
          >
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #1a2d45', display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
              <button
                onClick={() => setLeafNode(null)}
                style={{ background: 'rgba(0,80,100,0.5)', border: '1px solid #1a3a50', color: '#7fa8c9', borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
              >
                ← Retour
              </button>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {leafNode.title}
                </div>
                <div style={{ fontSize: 11, color: '#7fa8c9', marginTop: 2 }}>
                  {getBreadcrumb(leafNode.id, nodes)} · {leafFiles.length} élément{leafFiles.length > 1 ? 's' : ''} · {formatBytes(leafNode.size ?? 0)}
                </div>
              </div>
            </div>

            <div style={{ padding: 20, overflowY: 'auto' }}>
              {leafFiles.length === 0 ? (
                <div style={{ color: '#445566', fontSize: 13, textAlign: 'center', padding: '30px 0' }}>Dossier vide.</div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
                  {leafFiles.map((file) => (
                    <div
                      key={file.id}
                      onClick={() => openLeafFile(file)}
                      style={{
                        background: 'rgba(255,255,255,0.03)',
                        border: selectedNode?.id === file.id ? '1px solid #00bcd4' : '1px solid #1a2d45',
                        borderRadius: 8, padding: 10, cursor: 'pointer',
                      }}
                    >
                      <div style={{ width: '100%', height: 80, borderRadius: 5, background: '#04080f', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginBottom: 8 }}>
                        {file.type === 'image' && file.thumbnailUrl ? (
                          <img src={file.thumbnailUrl} alt={file.title} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                        ) : (
                          <span style={{ width: 12, height: 12, borderRadius: 3, background: NODE_COLORS[file.type] }} />
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: '#c0d0e0', fontWeight: 600, wordBreak: 'break-all', lineHeight: 1.3 }}>{file.title}</div>
                      <div style={{ fontSize: 10, color: '#556677', marginTop: 4 }}>{formatBytes(file.size ?? 0)}</div>
                    </div>
                  ))}
                </div>
              )}

              {selectedNode && leafNode.childrenIds.includes(selectedNode.id) && isTextLike(selectedNode.title) && selectedNode.handle && (
                <div style={{ marginTop: 18, borderTop: '1px solid #1a2d45', paddingTop: 14 }}>
                  <div style={{ fontSize: 10, color: '#334455', marginBottom: 6, letterSpacing: 1 }}>APERÇU — {selectedNode.title}</div>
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
            </div>
          </div>
        </div>
      )}

      {/* HUD 2D — nom + chemin complet du noeud survolé/sélectionné, lisible sans avoir à
          scruter la scène 3D. pointerEvents:none pour ne jamais bloquer l'interaction canvas. */}
      {activeNode && !leafNode && (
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

// Ligne récursive de l'arbre de dossiers de la barre latérale — uniquement les dossiers
// (fichiers/images visibles via la liste 2D terminale sur leur dossier parent). Le chevron
// ouvre/ferme localement l'arbre (browsing) ; cliquer le nom téléporte la caméra (cf. teleportTo).
function FolderTreeRow({ node, nodes, depth, expanded, onToggle, selectedId, relatedIds, onSelect }: {
  node: SpatialNodeType;
  nodes: Map<string, SpatialNodeType>;
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  selectedId: string | null;
  relatedIds: Set<string> | null;
  onSelect: (node: SpatialNodeType) => void;
}) {
  const childFolders = node.childrenIds
    .map((id) => nodes.get(id))
    .filter((n): n is SpatialNodeType => !!n && n.type === 'folder');
  const isOpen = expanded.has(node.id);
  const isSelected = selectedId === node.id;
  const isHighlighted = !!relatedIds && relatedIds.has(node.id);

  return (
    <div>
      <div
        onClick={() => onSelect(node)}
        style={{
          display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px',
          paddingLeft: 10 + depth * 16, borderRadius: 5, cursor: 'pointer',
          background: isSelected ? 'rgba(0,188,212,0.22)' : isHighlighted ? 'rgba(0,188,212,0.08)' : 'transparent',
          color: isSelected ? '#ffffff' : isHighlighted ? '#bfe6f5' : '#7799bb',
          fontSize: 12, fontWeight: isSelected ? 700 : 500,
        }}
      >
        {childFolders.length > 0 ? (
          <span
            onClick={(e) => { e.stopPropagation(); onToggle(node.id); }}
            style={{ width: 14, display: 'inline-block', textAlign: 'center', color: '#4a7590', fontSize: 10, flexShrink: 0 }}
          >
            {isOpen ? '▾' : '▸'}
          </span>
        ) : (
          <span style={{ width: 14, flexShrink: 0 }} />
        )}
        <span style={{ width: 9, height: 9, borderRadius: 2, background: NODE_COLORS.folder, flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.title}</span>
      </div>
      {isOpen && childFolders.map((child) => (
        <FolderTreeRow
          key={child.id}
          node={child}
          nodes={nodes}
          depth={depth + 1}
          expanded={expanded}
          onToggle={onToggle}
          selectedId={selectedId}
          relatedIds={relatedIds}
          onSelect={onSelect}
        />
      ))}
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

const sidebarStyle: CSSProperties = {
  position: 'absolute', top: 0, left: 0, bottom: 0, zIndex: 10, width: 300,
  background: 'rgba(4, 8, 16, 0.92)', borderRight: '1px solid #1a2d45',
  color: 'white', fontFamily: 'system-ui, sans-serif',
  backdropFilter: 'blur(10px)', display: 'flex', flexDirection: 'column',
};

const breadcrumbStyle: CSSProperties = {
  flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4,
  padding: '10px 18px', borderTop: '1px solid #1a2d45', borderBottom: '1px solid #1a2d45',
  fontSize: 12,
};

const treeScrollStyle: CSSProperties = {
  flex: 1, overflowY: 'auto', padding: '8px 8px 16px',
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
