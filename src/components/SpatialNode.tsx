import { useRef, useMemo, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Text, Line, Billboard, Image as DreiImage, RoundedBox } from '@react-three/drei';
import { Vector3 } from 'three';
import type { Group, Mesh, BufferGeometry, MeshStandardMaterial } from 'three';
import type { SpatialNode as SpatialNodeType, NodeKind } from '../types';

interface Props {
  node: SpatialNodeType;
  parentPosition: [number, number, number] | null;
  isSelected: boolean;
  /** true si ce noeud précis est survolé (indépendamment de la sélection cliquée) */
  isHovered: boolean;
  isExpanded: boolean;
  /** true si un noeud est actuellement actif (sélectionné OU survolé quelque part dans la scène) */
  isPathActive: boolean;
  /** true si ce noeud fait partie de la chaîne ancêtres/descendants du noeud actif */
  isRelated: boolean;
  onSelect: (node: SpatialNodeType) => void;
  onHover: (node: SpatialNodeType | null) => void;
}

export const NODE_COLORS: Record<NodeKind, string> = {
  folder: '#00bcd4',
  machine: '#ff5722',
  file: '#8bc34a',
  image: '#e0a030',
};

// Chemin actif dans l'arborescence — le noeud cliqué et tous ses ancêtres/descendants
// basculent en rouge foncé pour distinguer d'un coup d'oeil la branche en cours d'exploration.
const ACTIVE_PATH_COLOR = '#8b1a1a';
const RELATED_PATH_COLOR = '#5c1414';
// Fil lumineux des connexions : le segment qui touche directement le noeud actif/survolé
// s'illumine en cyan vif, le reste du chemin (ancêtres/descendants) en orange.
const LINE_GLOW_CYAN = '#00e5ff';
const LINE_GLOW_ORANGE = '#ff9800';

// Phase pseudo-aléatoire stable par id — donne à chaque noeud une oscillation
// désynchronisée de ses voisins, sans avoir à stocker d'état côté React.
function hashPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((Math.abs(h) % 1000) / 1000) * Math.PI * 2;
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  const units = ['Ko', 'Mo', 'Go'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toFixed(1)} ${units[i]}`;
}

export function SpatialNode({
  node, parentPosition, isSelected, isHovered, isExpanded, isPathActive, isRelated, onSelect, onHover,
}: Props) {
  const groupRef = useRef<Group>(null);
  const meshRef = useRef<Mesh<BufferGeometry, MeshStandardMaterial>>(null);
  const [localHover, setLocalHover] = useState(false);
  const active = localHover || isSelected;
  const baseColor = NODE_COLORS[node.type];
  const phase = useMemo(() => hashPhase(node.id), [node.id]);
  const isFolder = node.type === 'folder';
  const hasChildren = isFolder && node.childrenIds.length > 0;
  // Glow discret pour les noeuds actifs et pour ceux liés au chemin actif (ancêtres/descendants)
  const isGlowing = active || (isPathActive && isRelated && isFolder);
  // Chemin actif : le noeud sélectionné et toute sa branche (ancêtres + descendants) passent
  // en rouge foncé, pour repérer immédiatement le chemin en cours d'exploration dans la galaxie.
  const pathColor = isSelected ? ACTIVE_PATH_COLOR : (isPathActive && isRelated) ? RELATED_PATH_COLOR : null;
  const displayColor = pathColor ?? baseColor;

  // Dérive lente "galaxie vivante" — le noeud oscille doucement autour de sa position
  // de mise en page ; les lignes de connexion restent, elles, ancrées (cf. rendu plus bas).
  useFrame((state) => {
    if (!groupRef.current) return;
    const t = state.clock.elapsedTime;
    const dx = Math.cos(t * 0.35 + phase) * 0.06;
    const dy = Math.sin(t * 0.5 + phase) * 0.08;
    const dz = Math.sin(t * 0.3 + phase * 1.3) * 0.06;
    groupRef.current.position.set(node.position[0] + dx, node.position[1] + dy, node.position[2] + dz);

    if (meshRef.current && node.type === 'machine') {
      const pulse = Math.sin(t * 2) * 0.5 + 0.5;
      meshRef.current.material.emissiveIntensity = active ? 0.6 + pulse * 0.4 : 0.15 + pulse * 0.2;
    }
  });

  const depthScale = node.depth === 0 ? 1.6 : isFolder ? 1.1 : 0.75;
  // Les gros fichiers/images "pèsent" davantage à l'écran (échelle log, plafond bas pour
  // que les fichiers d'un dossier ouvert restent un groupe compact et non un nuage chaotique).
  // Les dossiers, eux, sont mis à l'échelle par leur poids total en octets — ainsi on repère
  // d'un coup d'oeil quel dossier est le plus volumineux dans la scène.
  const sizeScale =
    node.type === 'file' || node.type === 'image'
      ? Math.min(1.35, 1 + Math.log10((node.size ?? 0) + 1) / 16)
      : isFolder
        ? Math.min(2.1, 1 + Math.log10((node.size ?? 0) + 1) / 8)
        : 1;
  const scale = depthScale * sizeScale;

  const labelOffsetY = (isFolder ? 0.95 : node.type === 'image' ? 1.05 : 0.75) * scale;
  // Dossier fermé = "noyau" solide légèrement lumineux, signalant du contenu caché à explorer.
  // Dossier ouvert = glow atténué, le contenu affiché fait déjà le travail visuel.
  const emissiveIntensity = active
    ? 0.65
    : isFolder
      ? (isExpanded ? 0.18 : hasChildren ? 0.4 : 0.15)
      : isGlowing
        ? 0.3
        : node.type === 'machine' ? 0.2 : 0.06;

  const handleClick = (e: { stopPropagation: () => void }) => { e.stopPropagation(); onSelect(node); };
  const handleOver = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    setLocalHover(true);
    onHover(node);
    document.body.style.cursor = 'pointer';
  };
  const handleOut = () => {
    setLocalHover(false);
    onHover(null);
    document.body.style.cursor = 'auto';
  };

  // Dossiers : titre toujours visible (repères de navigation dans la galaxie).
  // Fichiers/images : titre uniquement au survol ou à la sélection (évite le "spaghetti" de texte).
  const showLabel = isFolder || active;

  return (
    <group>
      <group ref={groupRef} position={node.position}>
        {/* Géométrie du noeud — dépend du type */}
        {node.type === 'image' && node.thumbnailUrl ? (
          // Cadre 2D plat, toujours face caméra — évite les vignettes qui flottent
          // avec une orientation aléatoire et masquent les lignes de connexion.
          <Billboard>
            <group scale={scale} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
              <RoundedBox args={[1.3, 1.3, 0.04]} radius={0.06} smoothness={4} position={[0, 0, -0.03]}>
                <meshStandardMaterial color="#0a1420" emissive={displayColor} emissiveIntensity={active ? 0.35 : 0.1} roughness={0.5} metalness={0.2} />
              </RoundedBox>
              <DreiImage url={node.thumbnailUrl} transparent scale={[1.1, 1.1] as unknown as number} />
              {active && (
                <mesh position={[0, 0, -0.01]}>
                  <planeGeometry args={[1.35, 1.35]} />
                  <meshBasicMaterial color={isSelected ? ACTIVE_PATH_COLOR : '#ffffff'} transparent opacity={0.25} />
                </mesh>
              )}
            </group>
          </Billboard>
        ) : isFolder ? (
          <group scale={scale} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            {/* Corps du dossier — un clic bascule ouvert/fermé (cf. handleSelect dans App.tsx) */}
            <RoundedBox args={[1, 0.68, 0.18]} radius={0.07} smoothness={4}>
              <meshStandardMaterial color={displayColor} emissive={displayColor} emissiveIntensity={emissiveIntensity} roughness={0.25} metalness={0.35} />
            </RoundedBox>
            {/* Languette du dossier — relevée quand ouvert, à plat quand fermé */}
            <mesh position={[-0.22, 0.4, 0]} rotation={[isExpanded ? -0.35 : 0, 0, 0]}>
              <boxGeometry args={[0.45, 0.14, 0.16]} />
              <meshStandardMaterial color={displayColor} emissive={displayColor} emissiveIntensity={emissiveIntensity} roughness={0.25} metalness={0.35} />
            </mesh>
            {/* Noyau interne — visible seulement fermé, signale visuellement "du contenu est caché ici" */}
            {!isExpanded && hasChildren && (
              <mesh position={[0, 0, 0.02]}>
                <sphereGeometry args={[0.22, 16, 16]} />
                <meshStandardMaterial color="#ffffff" emissive={displayColor} emissiveIntensity={0.8} transparent opacity={0.55} roughness={0.3} />
              </mesh>
            )}
            {/* Anneau discret indiquant un dossier ouvert avec du contenu affiché */}
            {isExpanded && hasChildren && (
              <mesh rotation={[Math.PI / 2, 0, 0]}>
                <ringGeometry args={[0.72, 0.78, 32]} />
                <meshBasicMaterial color={displayColor} transparent opacity={0.35} />
              </mesh>
            )}
          </group>
        ) : (
          <mesh ref={meshRef} scale={scale} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
            {node.type === 'machine' ? <octahedronGeometry args={[0.55]} /> : <boxGeometry args={[0.5, 0.5, 0.5]} />}
            <meshStandardMaterial color={displayColor} emissive={displayColor} emissiveIntensity={emissiveIntensity} roughness={0.2} metalness={0.4} />
          </mesh>
        )}

        {/* Label — dossiers toujours nommés (repères de navigation), fichiers/images uniquement
            au survol ou à la sélection. Plaque de fond opaque + texte blanc pour rester lisible
            par-dessus le fond étoilé, quelle que soit la couleur du noeud en arrière-plan. */}
        {showLabel && (
          <Billboard position={[0, labelOffsetY, 0]}>
            <LabelPlate
              title={node.title}
              subtitle={isFolder && (node.size ?? 0) > 0 ? formatBytesShort(node.size ?? 0) : undefined}
              fontSize={node.depth === 0 ? 0.46 : isFolder ? 0.36 : 0.32}
              accentColor={displayColor}
            />
          </Billboard>
        )}
      </group>

      {/* Connexion vers le parent — ancrée aux positions de mise en page (pas d'oscillation)
          pour garder la structure lisible pendant que les noeuds dérivent doucement */}
      {parentPosition && (
        <ConnectionLine
          points={[node.position, parentPosition]}
          isExactActive={isSelected || isHovered}
          isRelated={isRelated}
          isPathActive={isPathActive}
        />
      )}
    </group>
  );
}

// Plaque de fond haute-lisibilité pour les labels 3D : fond opaque bleu nuit + texte blanc pur
// avec contour épais (simule un poids "bold" sans dépendre d'une police externe), et un liseré
// de couleur en haut pour garder un repère visuel rapide du type/état du noeud.
function LabelPlate({ title, subtitle, fontSize, accentColor }: {
  title: string;
  subtitle?: string;
  fontSize: number;
  accentColor: string;
}) {
  const charWidth = fontSize * 0.58;
  const subFontSize = fontSize * 0.5;
  const titleWidth = title.length * charWidth;
  const subtitleWidth = subtitle ? subtitle.length * subFontSize * 0.58 : 0;
  const plateWidth = Math.min(7, Math.max(titleWidth, subtitleWidth) + 0.5);
  const plateHeight = subtitle ? fontSize * 1.9 : fontSize * 1.6;

  return (
    <group>
      <RoundedBox args={[plateWidth, plateHeight, 0.03]} radius={0.06} smoothness={2} position={[0, 0, -0.02]}>
        <meshBasicMaterial color="#050b16" transparent opacity={0.88} />
      </RoundedBox>
      <mesh position={[0, plateHeight / 2 - 0.02, -0.015]}>
        <planeGeometry args={[plateWidth, 0.045]} />
        <meshBasicMaterial color={accentColor} transparent opacity={0.95} />
      </mesh>
      <Text
        position={[0, subtitle ? plateHeight / 2 - fontSize * 0.85 : 0, 0]}
        fontSize={fontSize}
        color="#ffffff"
        anchorX="center"
        anchorY="middle"
        maxWidth={plateWidth - 0.3}
        outlineWidth={fontSize * 0.05}
        outlineColor="#050b16"
      >
        {title}
      </Text>
      {subtitle && (
        <Text
          position={[0, -plateHeight / 2 + subFontSize * 0.85, 0]}
          fontSize={subFontSize}
          color="#8fd8ee"
          anchorX="center"
          anchorY="middle"
        >
          {subtitle}
        </Text>
      )}
    </group>
  );
}

// Ligne de connexion parent → enfant. Le segment touchant directement le noeud actif/survolé
// s'illumine en cyan (avec halo), le reste du chemin actif (ancêtres/descendants) en orange,
// et tout le reste retombe à 10% d'opacité dès qu'un chemin est actif ailleurs dans la scène.
function ConnectionLine({ points, isExactActive, isRelated, isPathActive }: {
  points: [[number, number, number], [number, number, number]];
  isExactActive: boolean;
  isRelated: boolean;
  isPathActive: boolean;
}) {
  const lineRef = useRef<{ material?: { opacity: number } } | null>(null);
  const { camera } = useThree();
  const midpoint = useMemo(
    () => new Vector3((points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2, (points[0][2] + points[1][2]) / 2),
    [points]
  );

  const isOnPath = isPathActive && isRelated && !isExactActive;

  useFrame(() => {
    const mat = lineRef.current?.material;
    if (!mat) return;
    const dist = camera.position.distanceTo(midpoint);
    const distanceFade = Math.max(0.12, 1 - dist / 70);
    const target = isExactActive ? 1 : isOnPath ? 0.9 : isPathActive ? 0.1 : distanceFade;
    mat.opacity += (target - mat.opacity) * 0.15;
  });

  const color = isExactActive ? LINE_GLOW_CYAN : isOnPath ? LINE_GLOW_ORANGE : '#1a2d45';
  const lineWidth = isExactActive ? 3 : isOnPath ? 2 : 1;

  return (
    <>
      {/* Halo — ligne plus large et translucide derrière la ligne nette, simule un glow */}
      {(isExactActive || isOnPath) && (
        <Line points={points} color={color} lineWidth={lineWidth + 5} transparent opacity={0.22} />
      )}
      <Line
        ref={lineRef as never}
        points={points}
        color={color}
        lineWidth={lineWidth}
        transparent
        opacity={0.5}
      />
    </>
  );
}
