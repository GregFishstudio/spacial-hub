import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text, Line } from '@react-three/drei';
import { Mesh } from 'three';
import type { SpatialNode as SpatialNodeType } from '../types';

interface Props {
  node: SpatialNodeType;
  parentPosition: [number, number, number] | null;
  isSelected: boolean;
  onSelect: (node: SpatialNodeType) => void;
}

const NODE_COLORS: Record<SpatialNodeType['type'], string> = {
  folder: '#00bcd4',
  machine: '#ff5722',
  file: '#8bc34a',
};

export function SpatialNode({ node, parentPosition, isSelected, onSelect }: Props) {
  const meshRef = useRef<Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const baseColor = NODE_COLORS[node.type];
  const active = hovered || isSelected;

  // Machine nodes pulse slowly; selected nodes also pulse
  useFrame((state) => {
    if (!meshRef.current) return;
    if (node.type === 'machine' || isSelected) {
      const pulse = Math.sin(state.clock.elapsedTime * 2) * 0.5 + 0.5;
      meshRef.current.material.emissiveIntensity = active ? 0.6 + pulse * 0.4 : 0.1 + pulse * 0.2;
    }
  });

  // Root folder is bigger
  const scale = node.depth === 0 ? 1.5 : node.type === 'folder' ? 1.0 : 0.75;

  return (
    <group>
      <mesh
        ref={meshRef}
        position={node.position}
        scale={scale}
        onClick={(e) => { e.stopPropagation(); onSelect(node); }}
        onPointerOver={(e) => { e.stopPropagation(); setHovered(true); document.body.style.cursor = 'pointer'; }}
        onPointerOut={() => { setHovered(false); document.body.style.cursor = 'auto'; }}
      >
        {node.type === 'folder' ? (
          <sphereGeometry args={[0.6, 32, 32]} />
        ) : node.type === 'machine' ? (
          <octahedronGeometry args={[0.55]} />
        ) : (
          <boxGeometry args={[0.5, 0.5, 0.5]} />
        )}
        <meshStandardMaterial
          color={baseColor}
          emissive={baseColor}
          emissiveIntensity={active ? 0.6 : node.type === 'machine' ? 0.2 : 0.05}
          roughness={0.2}
          metalness={0.4}
        />
      </mesh>

      {/* Label flottant — visible uniquement au hover ou si sélectionné */}
      {(active || node.depth <= 1) && (
        <Text
          position={[node.position[0], node.position[1] + (scale * 0.6) + 0.55, node.position[2]]}
          fontSize={node.depth === 0 ? 0.5 : 0.28}
          color={isSelected ? '#ffffff' : hovered ? '#c0e8ff' : '#6688aa'}
          anchorX="center"
          anchorY="bottom"
          maxWidth={6}
          outlineWidth={0.02}
          outlineColor="#0a0e17"
        >
          {node.title}
        </Text>
      )}

      {/* Connexion vers le parent — corrigé avec <Line> de drei */}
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
