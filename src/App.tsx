import { useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, Stars } from '@react-three/drei';
import type { SpatialNode as SpatialNodeType } from './types';
import { SpatialNode } from './components/SpatialNode';

export default function App() {
  const [nodes, setNodes] = useState<Map<string, SpatialNodeType>>(new Map());
  const [rootId, setRootId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<SpatialNodeType | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const handleOpenFolder = async () => {
    try {
      setIsScanning(true);
      setSelectedNode(null);
      // @ts-ignore — File System Access API (Chrome/Edge)
      const directoryHandle = await window.showDirectoryPicker();
      const newNodes = new Map<string, SpatialNodeType>();

      const rootUUID = await scanDirectory(directoryHandle, null, newNodes);
      recalculatePositions(rootUUID, [0, 0, 0], 6, newNodes, 0);

      setNodes(newNodes);
      setRootId(rootUUID);
    } catch (err) {
      // Utilisateur a annulé ou accès refusé — rien à faire
    } finally {
      setIsScanning(false);
    }
  };

  const handleSelect = (node: SpatialNodeType) => {
    setSelectedNode(prev => prev?.id === node.id ? null : node);
  };

  const scanDirectory = async (
    dirHandle: any,
    parentId: string | null,
    map: Map<string, SpatialNodeType>
  ): Promise<string> => {
    const id = crypto.randomUUID();
    const node: SpatialNodeType = {
      id,
      title: dirHandle.name,
      type: 'folder',
      parentId,
      childrenIds: [],
      position: [0, 0, 0],
      depth: 0,
    };
    map.set(id, node);

    if (parentId && map.has(parentId)) {
      map.get(parentId)!.childrenIds.push(id);
    }

    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        await scanDirectory(entry, id, map);
      } else {
        const fileId = crypto.randomUUID();
        const isMachine = /^(machine|server|node|sensor|router|switch)\b/i.test(entry.name);
        const fileNode: SpatialNodeType = {
          id: fileId,
          title: entry.name,
          type: isMachine ? 'machine' : 'file',
          parentId: id,
          childrenIds: [],
          position: [0, 0, 0],
          depth: 0,
        };
        map.set(fileId, fileNode);
        node.childrenIds.push(fileId);
      }
    }
    return id;
  };

  const recalculatePositions = (
    nodeId: string,
    center: [number, number, number],
    radius: number,
    map: Map<string, SpatialNodeType>,
    depth: number
  ) => {
    const node = map.get(nodeId);
    if (!node) return;

    node.position = [...center];
    node.depth = depth;

    const children = node.childrenIds;
    if (children.length === 0) return;

    // Sépare les sous-dossiers (gros) des fichiers (petits) pour un layout propre
    const subFolders = children.filter(id => map.get(id)?.type === 'folder');
    const files = children.filter(id => map.get(id)?.type !== 'folder');

    const placeGroup = (ids: string[], baseRadius: number, yOffset: number) => {
      ids.forEach((childId, index) => {
        const angle = (index / ids.length) * Math.PI * 2;
        const childPos: [number, number, number] = [
          center[0] + Math.cos(angle) * baseRadius,
          center[1] + yOffset,
          center[2] + Math.sin(angle) * baseRadius,
        ];
        recalculatePositions(childId, childPos, baseRadius * 0.55, map, depth + 1);
      });
    };

    // Sous-dossiers : couche basse, grand rayon
    if (subFolders.length > 0) placeGroup(subFolders, radius, -2.5);
    // Fichiers : couche encore plus basse, rayon plus petit
    if (files.length > 0) placeGroup(files, radius * 0.6, -4.5);
  };

  // Statistiques
  const totalFolders = Array.from(nodes.values()).filter(n => n.type === 'folder').length;
  const totalFiles = Array.from(nodes.values()).filter(n => n.type === 'file').length;
  const totalMachines = Array.from(nodes.values()).filter(n => n.type === 'machine').length;

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#060b14', position: 'relative' }}>

      {/* Panneau de contrôle — haut gauche */}
      <div style={panelStyle}>
        <h2 style={{ margin: '0 0 4px 0', color: '#00bcd4', fontSize: 16, fontWeight: 700, letterSpacing: 1 }}>
          SPATIAL HUB
        </h2>
        <p style={{ fontSize: 11, margin: '0 0 14px 0', color: '#445566' }}>
          Moteur de supervision 3D — Local First
        </p>
        <button
          onClick={handleOpenFolder}
          disabled={isScanning}
          style={buttonStyle}
        >
          {isScanning ? 'Scan en cours...' : 'Ouvrir un dossier source'}
        </button>

        {nodes.size > 0 && (
          <div style={{ marginTop: 14, borderTop: '1px solid #1a2d45', paddingTop: 12 }}>
            <Stat label="Dossiers" value={totalFolders} color="#00bcd4" />
            <Stat label="Fichiers" value={totalFiles} color="#8bc34a" />
            {totalMachines > 0 && <Stat label="Machines" value={totalMachines} color="#ff5722" />}
            <Stat label="Total noeuds" value={nodes.size} color="#7788aa" />
          </div>
        )}

        {!rootId && (
          <div style={{ marginTop: 14, fontSize: 11, color: '#334455', lineHeight: 1.6 }}>
            <div>Molette — zoom</div>
            <div>Clic gauche — orbite</div>
            <div>Clic sur noeud — détails</div>
          </div>
        )}
      </div>

      {/* Panneau d'info — haut droit, affiché si un noeud est sélectionné */}
      {selectedNode && (
        <div style={{ ...panelStyle, left: 'auto', right: 20, minWidth: 200 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ color: '#00bcd4', fontWeight: 700, fontSize: 12, letterSpacing: 1 }}>NOEUD SÉLECTIONNÉ</span>
            <button
              onClick={() => setSelectedNode(null)}
              style={{ background: 'none', border: 'none', color: '#445566', cursor: 'pointer', fontSize: 16, padding: 0, lineHeight: 1 }}
            >×</button>
          </div>
          <div style={{ fontSize: 14, color: '#c0d0e0', marginBottom: 6, wordBreak: 'break-all' }}>
            {selectedNode.title}
          </div>
          <TypeBadge type={selectedNode.type} />
          <div style={{ marginTop: 10, fontSize: 11, color: '#445566' }}>
            <div>Profondeur : <span style={{ color: '#7799bb' }}>{selectedNode.depth}</span></div>
            <div>Enfants : <span style={{ color: '#7799bb' }}>{selectedNode.childrenIds.length}</span></div>
            <div style={{ marginTop: 4, fontFamily: 'monospace', fontSize: 10, color: '#2a3d55', wordBreak: 'break-all' }}>
              id: {selectedNode.id.slice(0, 8)}...
            </div>
          </div>
        </div>
      )}

      {/* Moteur de rendu 3D */}
      <Canvas
        camera={{ position: [0, 12, 20], fov: 55 }}
        onClick={() => setSelectedNode(null)}
      >
        <color attach="background" args={['#060b14']} />
        <fog attach="fog" args={['#060b14', 30, 80]} />

        <Stars radius={120} depth={60} count={6000} factor={4} saturation={0} fade speed={0.5} />

        <ambientLight intensity={0.3} />
        <pointLight position={[0, 20, 0]} intensity={1.2} color="#00bcd4" />
        <pointLight position={[15, 5, 10]} intensity={0.5} color="#4466ff" />
        <pointLight position={[-15, 5, -10]} intensity={0.5} color="#ff5722" />

        {Array.from(nodes.values()).map((node) => {
          const parentNode = node.parentId ? nodes.get(node.parentId) : null;
          return (
            <SpatialNode
              key={node.id}
              node={node}
              parentPosition={parentNode ? parentNode.position : null}
              isSelected={selectedNode?.id === node.id}
              onSelect={handleSelect}
            />
          );
        })}

        <OrbitControls enableDamping dampingFactor={0.06} minDistance={2} maxDistance={60} />
      </Canvas>
    </div>
  );
}

// — Sous-composants UI —

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 4 }}>
      <span style={{ color: '#445566' }}>{label}</span>
      <span style={{ color, fontWeight: 700 }}>{value}</span>
    </div>
  );
}

function TypeBadge({ type }: { type: SpatialNodeType['type'] }) {
  const map = {
    folder: { label: 'DOSSIER', color: '#00bcd4' },
    file: { label: 'FICHIER', color: '#8bc34a' },
    machine: { label: 'MACHINE', color: '#ff5722' },
  };
  const { label, color } = map[type];
  return (
    <span style={{
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: 3,
      fontSize: 10,
      fontWeight: 700,
      letterSpacing: 1,
      background: color + '22',
      color,
      border: `1px solid ${color}55`,
    }}>
      {label}
    </span>
  );
}

// — Styles partagés —

const panelStyle: React.CSSProperties = {
  position: 'absolute',
  top: 20,
  left: 20,
  zIndex: 10,
  background: 'rgba(6, 11, 20, 0.88)',
  padding: '16px 18px',
  borderRadius: 8,
  border: '1px solid #1a2d45',
  color: 'white',
  fontFamily: 'system-ui, sans-serif',
  minWidth: 200,
  backdropFilter: 'blur(8px)',
};

const buttonStyle: React.CSSProperties = {
  background: 'linear-gradient(135deg, #007a8a, #00bcd4)',
  border: 'none',
  padding: '9px 14px',
  color: 'white',
  fontWeight: 700,
  fontSize: 12,
  borderRadius: 5,
  cursor: 'pointer',
  width: '100%',
  letterSpacing: 0.5,
};
