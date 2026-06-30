import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text, Line, Billboard, Image as DreiImage, RoundedBox } from '@react-three/drei';
import type { Mesh, BufferGeometry, MeshStandardMaterial } from 'three';
import type { SpatialNode as SpatialNodeType, NodeKind } from '../types';

interface Props {
  node: SpatialNodeType;
  parentPosition: [number, number, number] | null;
  isSelected: boolean;
  faceCamera: boolean;
  onSelect: (node: SpatialNodeType) => void;
}

const NODE_COLORS: Record<NodeKind, string> = {
  folder: '#00bcd4',
  machine: '#ff5722',
  file: '#8bc34a',
  image: '#e0a030',
};

export function SpatialNode({ node, parentPosition, isSelected, faceCamera, onSelect }: Props) {
  const meshRef = useRef<Mesh<BufferGeometry, MeshStandardMaterial>>(null);
  const [hovered, setHovered] = useState(false);
  const active = hovered || isSelected;
  const baseColor = NODE_COLORS[node.type];

  // Pulsation lente — réservée aux machines (supervision) pour signaler une activité
  useFrame((state) => {
    if (!meshRef.current || node.type !== 'machine') return;
    const pulse = Math.sin(state.clock.elapsedTime * 2) * 0.5 + 0.5;
    meshRef.current.material.emissiveIntensity = active ? 0.6 + pulse * 0.4 : 0.15 + pulse * 0.2;
  });

  const scale = node.depth === 0 ? 1.6 : node.type === 'folder' ? 1.1 : 0.85;
  const labelY = node.position[1] + (node.type === 'folder' ? 0.85 : node.type === 'image' ? 0.95 : 0.65) * scale;
  const emissiveIntensity = active ? 0.6 : node.type === 'machine' ? 0.2 : 0.06;

  const handleClick = (e: { stopPropagation: () => void }) => { e.stopPropagation(); onSelect(node); };
  const handleOver = (e: { stopPropagation: () => void }) => { e.stopPropagation(); setHovered(true); document.body.style.cursor = 'pointer'; };
  const handleOut = () => { setHovered(false); document.body.style.cursor = 'auto'; };

  return (
    <group>
      {/* Géométrie du noeud — dépend du type */}
      {node.type === 'image' && node.thumbnailUrl ? (
        <group position={node.position} scale={scale}>
          <DreiImage
            url={node.thumbnailUrl}
            transparent
            scale={[1.15, 1.15] as unknown as number}
            onClick={handleClick}
            onPointerOver={handleOver}
            onPointerOut={handleOut}
          />
          {active && (
            <mesh position={[0, 0, -0.02]}>
              <planeGeometry args={[1.35, 1.35]} />
              <meshBasicMaterial color={isSelected ? '#00bcd4' : '#ffffff'} transparent opacity={0.35} />
            </mesh>
          )}
        </group>
      ) : node.type === 'folder' ? (
        <group
          position={node.position}
          scale={scale}
          onClick={handleClick}
          onPointerOver={handleOver}
          onPointerOut={handleOut}
        >
          {/* Corps du dossier */}
          <RoundedBox args={[1, 0.68, 0.18]} radius={0.07} smoothness={4}>
            <meshStandardMaterial color={baseColor} emissive={baseColor} emissiveIntensity={emissiveIntensity} roughness={0.25} metalness={0.35} />
          </RoundedBox>
          {/* Languette du dossier */}
          <mesh position={[-0.22, 0.4, 0]}>
            <boxGeometry args={[0.45, 0.14, 0.16]} />
            <meshStandardMaterial color={baseColor} emissive={baseColor} emissiveIntensity={emissiveIntensity} roughness={0.25} metalness={0.35} />
          </mesh>
        </group>
      ) : (
        <mesh
          ref={meshRef}
          position={node.position}
          scale={scale}
          onClick={handleClick}
          onPointerOver={handleOver}
          onPointerOut={handleOut}
        >
          {node.type === 'machine' ? <octahedronGeometry args={[0.55]} /> : <boxGeometry args={[0.5, 0.5, 0.5]} />}
          <meshStandardMaterial color={baseColor} emissive={baseColor} emissiveIntensity={emissiveIntensity} roughness={0.2} metalness={0.4} />
        </mesh>
      )}

      {/* Label flottant */}
      {(active || node.depth <= 1) && (
        <NodeLabel
          position={[node.position[0], labelY, node.position[2]]}
          text={node.title}
          fontSize={node.depth === 0 ? 0.5 : 0.28}
          color={isSelected ? '#ffffff' : hovered ? '#c0e8ff' : '#6688aa'}
          billboard={faceCamera}
        />
      )}

      {/* Connexion vers le parent */}
      {parentPosition && (
        <Line
          points={[node.position, parentPosition]}
          color={isSelected ? '#00bcd4' : active ? '#336688' : '#1a2d45'}
          lineWidth={isSelected ? 2 : 1}
        />
      )}
    </group>
  );
}

function NodeLabel({ position, text, fontSize, color, billboard }: {
  position: [number, number, number];
  text: string;
  fontSize: number;
  color: string;
  billboard: boolean;
}) {
  const textEl = (
    <Text fontSize={fontSize} color={color} anchorX="center" anchorY="bottom" maxWidth={6} outlineWidth={0.02} outlineColor="#0a0e17">
      {text}
    </Text>
  );
  if (billboard) {
    return <Billboard position={position}>{textEl}</Billboard>;
  }
  return <group position={position}>{textEl}</group>;
}
