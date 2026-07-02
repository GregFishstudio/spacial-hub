import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text, Billboard, RoundedBox } from '@react-three/drei';
import { DoubleSide, Vector3 } from 'three';
import type { Group, Mesh } from 'three';
import type { SpatialNode as SpatialNodeType, NodeKind } from '../types';

export const NODE_COLORS: Record<NodeKind, string> = {
  folder: '#00bcd4',
  machine: '#ff5722',
  file: '#8bc34a',
  image: '#e0a030',
};

// Chemin actif : le noeud sélectionné et toute sa branche (ancêtres + descendants) passent
// en rouge foncé pour distinguer d'un coup d'oeil la branche en cours d'exploration.
const ACTIVE_PATH_COLOR = '#8b1a1a';
const RELATED_PATH_COLOR = '#5c1414';
// Anneaux d'orbite : le segment qui mène directement au noeud actif/survolé s'illumine en cyan,
// le reste du chemin actif (ancêtres/descendants) en orange, tout le reste reste discret.
const RING_GLOW_CYAN = '#00e5ff';
const RING_GLOW_ORANGE = '#ff9800';

// Registre des objets 3D vivants des planètes (id → Group), peuplé par chaque PlanetNode au montage.
// Permet à la caméra de suivre la position MONDE réelle d'une planète en orbite (cf. CameraTravel),
// sans avoir à faire remonter cette position via des re-renders React à chaque frame.
export const PlanetRefsContext = createContext<Map<string, Group> | null>(null);

// Registre des micro-corrections anti-collision (id → décalage courant), peuplé par
// OrbitRepulsion et lu par chaque PlanetNode pour légèrement écarter deux orbites de branches
// différentes qui se chevaucheraient sinon dans l'espace monde (les orbites sont calculées
// localement à chaque parent, donc rien ne les empêche nativement de se croiser ailleurs).
export const RepulsionOffsetsContext = createContext<Map<string, Vector3> | null>(null);

function hashFrac(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 1000;
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  const units = ['Ko', 'Mo', 'Go'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toFixed(1)} ${units[i]}`;
}

// Rayon d'une planète — dossiers : échelle logarithmique sur le poids total en octets (ou le
// nombre de fichiers si la taille n'est pas encore connue) ; machines : taille fixe modeste.
// Les fichiers/images ne sont jamais rendus en 3D (cf. liste 2D terminale des dossiers-feuilles).
export function planetRadius(node: SpatialNodeType): number {
  if (node.type === 'machine') return 0.42;
  const weight = node.size || node.fileCount || 0;
  return Math.min(2.6, Math.max(0.42, 0.42 + Math.log10(weight + 1) * 0.26));
}

// Écart garanti entre deux anneaux consécutifs — couvre le pire cas (deux planètes au rayon
// maximum côte à côte) pour qu'aucune sous-planète ne puisse jamais chevaucher sa voisine ou
// son parent, quelle que soit la taille réelle des dossiers.
const MAX_PLANET_RADIUS = 2.6;
const ORBIT_GAP = 1.3;
const ORBIT_RING_STEP = MAX_PLANET_RADIUS * 2 + ORBIT_GAP;

// Rayon d'orbite du i-ème enfant orbital autour d'un parent de rayon `parentR` — anneaux
// concentriques façon système solaire, espacés assez largement pour ne jamais se toucher,
// avec une légère variation stable par id pour éviter un alignement parfaitement mécanique.
function orbitRadiusFor(parentR: number, childR: number, index: number, childId: string): number {
  return parentR + childR + ORBIT_GAP + index * ORBIT_RING_STEP + hashFrac(childId) * 0.6;
}

interface PlanetNodeProps {
  node: SpatialNodeType;
  nodes: Map<string, SpatialNodeType>;
  depth: number;
  /** Rayon d'orbite autour du parent — 0 pour la racine, qui reste fixe au centre */
  orbitRadius: number;
  expandedIds: Set<string>;
  selectedId: string | null;
  hoveredId: string | null;
  /** Ids en relation avec le noeud actif (lui + ancêtres + descendants) ; null = aucun noeud actif */
  relatedIds: Set<string> | null;
  onSelect: (node: SpatialNodeType) => void;
  onHover: (node: SpatialNodeType | null) => void;
}

export function PlanetNode({
  node, nodes, depth, orbitRadius, expandedIds, selectedId, hoveredId, relatedIds, onSelect, onHover,
}: PlanetNodeProps) {
  const groupRef = useRef<Group>(null);
  const meshRef = useRef<Mesh>(null);
  const planetRefs = useContext(PlanetRefsContext);
  const repulsionOffsets = useContext(RepulsionOffsetsContext);
  const [localHover, setLocalHover] = useState(false);

  const isRoot = node.parentId === null;
  const radius = useMemo(() => planetRadius(node), [node]);
  const seed = useMemo(() => hashFrac(node.id), [node.id]);
  const phase = seed * Math.PI * 2;
  // Kepler-esque : plus l'orbite est large, plus la révolution est lente. Le sens alterne
  // selon l'id pour un mouvement moins mécanique, plus "vivant".
  const orbitSpeed = isRoot ? 0 : (0.22 / Math.sqrt(orbitRadius)) * (0.7 + seed * 0.6) * (seed > 0.5 ? 1 : -1);
  const yJitter = (seed - 0.5) * 0.7;
  // Inclinaison du plan d'orbite — sans elle, toutes les planètes d'un même parent resteraient
  // sur un disque plat en Y quel que soit leur éloignement caméra. Chaque enfant incline son
  // orbite autour de l'axe X d'un angle stable (jusqu'à ~40°), ce qui répartit la scène dans un
  // vrai volume 3D (profondeur ET altitude) plutôt qu'un anneau horizontal vu de biais.
  const inclination = (hashFrac(node.id + 'incl') - 0.5) * 1.4;
  const cosIncl = Math.cos(inclination);
  const sinIncl = Math.sin(inclination);
  // Vitesse de rotation propre (spin sur son axe) — discrète, juste assez pour que la scène
  // ne paraisse jamais figée même quand rien n'orbite (ex: la racine).
  const spinSpeed = 0.06 + seed * 0.08;

  useFrame((state) => {
    if (!groupRef.current) return;
    const t = state.clock.elapsedTime;
    const offset = repulsionOffsets?.get(node.id);
    if (isRoot) {
      // Respiration légère — la racine reste le centre stable du système, jamais totalement figée.
      groupRef.current.position.set(
        Math.sin(t * 0.15) * 0.12 + (offset?.x ?? 0),
        Math.cos(t * 0.2) * 0.08 + (offset?.y ?? 0) * 0.3,
        (offset?.z ?? 0)
      );
    } else {
      const angle = phase + t * orbitSpeed;
      const baseX = Math.cos(angle) * orbitRadius;
      const baseZ = Math.sin(angle) * orbitRadius;
      // Rotation du cercle d'orbite autour de l'axe X par `inclination` — le X reste inchangé,
      // Y/Z se répartissent selon l'angle d'inclinaison propre à ce noeud.
      const inclY = baseZ * sinIncl;
      const inclZ = baseZ * cosIncl;
      groupRef.current.position.set(
        baseX + (offset?.x ?? 0),
        inclY + yJitter + (offset?.y ?? 0),
        inclZ + (offset?.z ?? 0)
      );
    }
    if (meshRef.current) meshRef.current.rotation.y = t * spinSpeed;
  });

  // Le parent d'une planète a besoin de connaître sa position MONDE réelle (caméra qui la suit,
  // future navigation) — chaque planète s'enregistre donc dans le registre partagé au montage.
  useEffect(() => {
    if (!planetRefs || !groupRef.current) return;
    const g = groupRef.current;
    planetRefs.set(node.id, g);
    return () => { if (planetRefs.get(node.id) === g) planetRefs.delete(node.id); };
  }, [planetRefs, node.id]);

  const isFolder = node.type === 'folder';
  const isSelected = selectedId === node.id;
  const isHovered = hoveredId === node.id;
  const active = isSelected || isHovered || localHover;
  const isRelated = !relatedIds || relatedIds.has(node.id);
  const isPathActive = !!selectedId || !!hoveredId;
  const pathColor = isSelected ? ACTIVE_PATH_COLOR : (isPathActive && isRelated) ? RELATED_PATH_COLOR : null;
  const baseColor = NODE_COLORS[node.type];
  const displayColor = pathColor ?? baseColor;

  const orbitableChildren = useMemo(
    () => node.childrenIds.filter((id) => {
      const c = nodes.get(id);
      return c && (c.type === 'folder' || c.type === 'machine');
    }),
    [node.childrenIds, nodes]
  );
  const isLeaf = isFolder && orbitableChildren.length === 0;
  const isExpanded = expandedIds.has(node.id);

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

  const emissiveIntensity = active ? 0.75 : pathColor ? 0.4 : node.type === 'machine' ? 0.3 : 0.18;
  // Dossiers toujours nommés (repères de navigation) ; machines uniquement au survol/sélection
  // pour ne pas surcharger la scène de petits satellites étiquetés en permanence.
  const showLabel = isFolder || active;

  return (
    <group ref={groupRef}>
      {node.type === 'machine' ? (
        <mesh ref={meshRef} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
          <octahedronGeometry args={[radius, 1]} />
          <meshStandardMaterial color={displayColor} emissive={displayColor} emissiveIntensity={emissiveIntensity} roughness={0.3} metalness={0.5} />
        </mesh>
      ) : (
        <mesh ref={meshRef} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
          <sphereGeometry args={[radius, 40, 28]} />
          <meshStandardMaterial color={displayColor} emissive={displayColor} emissiveIntensity={emissiveIntensity} roughness={0.4} metalness={0.25} />
        </mesh>
      )}

      {/* Anneau à la Saturne — signale un dossier fermé qui contient encore des sous-planètes */}
      {isFolder && !isExpanded && orbitableChildren.length > 0 && (
        <mesh rotation={[Math.PI / 2.5, 0.3, 0]}>
          <ringGeometry args={[radius * 1.4, radius * 1.65, 48]} />
          <meshBasicMaterial color={displayColor} transparent opacity={0.55} side={DoubleSide} />
        </mesh>
      )}

      {/* Noyau — signale un dossier-feuille (uniquement des fichiers) : clic → liste 2D terminale */}
      {isLeaf && (
        <mesh>
          <sphereGeometry args={[radius * 0.5, 16, 16]} />
          <meshStandardMaterial color="#ffffff" emissive={displayColor} emissiveIntensity={0.9} transparent opacity={0.6} roughness={0.3} />
        </mesh>
      )}

      {showLabel && (
        <Billboard position={[0, radius + 0.45, 0]}>
          <LabelPlate
            title={node.title}
            subtitle={isFolder && (node.size ?? 0) > 0 ? formatBytesShort(node.size ?? 0) : undefined}
            fontSize={depth === 0 ? 0.46 : isFolder ? 0.34 : 0.28}
            accentColor={displayColor}
          />
        </Billboard>
      )}

      {/* Orbites + sous-planètes — uniquement si le dossier est ouvert (divulgation progressive) */}
      {isFolder && isExpanded && orbitableChildren.map((childId, i) => {
        const child = nodes.get(childId);
        if (!child) return null;
        const childOrbitRadius = orbitRadiusFor(radius, planetRadius(child), i, childId);
        const exact = childId === selectedId || childId === hoveredId;
        const related = isPathActive && (!relatedIds || relatedIds.has(childId));
        const ringColor = exact ? RING_GLOW_CYAN : related ? RING_GLOW_ORANGE : '#1a2d45';
        const ringOpacity = exact ? 0.9 : related ? 0.55 : 0.18;
        // Même inclinaison que celle calculée dans PlanetNode pour cet enfant — l'anneau visuel
        // doit épouser le plan d'orbite réel, sinon la planète semblerait s'en écarter.
        const childInclination = (hashFrac(childId + 'incl') - 0.5) * 1.4;
        return (
          <group key={childId}>
            <mesh rotation={[Math.PI / 2 + childInclination, 0, 0]}>
              <ringGeometry args={[childOrbitRadius - 0.012, childOrbitRadius + 0.012, 96]} />
              <meshBasicMaterial color={ringColor} transparent opacity={ringOpacity} side={DoubleSide} />
            </mesh>
            <PlanetNode
              node={child}
              nodes={nodes}
              depth={depth + 1}
              orbitRadius={childOrbitRadius}
              expandedIds={expandedIds}
              selectedId={selectedId}
              hoveredId={hoveredId}
              relatedIds={relatedIds}
              onSelect={onSelect}
              onHover={onHover}
            />
          </group>
        );
      })}
    </group>
  );
}

// Répulsion douce entre planètes — corrige les micro-collisions entre orbites de branches
// différentes (chaque orbite n'est calculée que par rapport à SON parent, rien n'empêche
// nativement deux branches distinctes de se croiser ailleurs dans l'espace monde). Tourne une
// fois par frame sur l'ensemble des planètes montées : O(n²) mais n reste petit (seules les
// planètes actuellement visibles/ouvertes sont enregistrées).
export function OrbitRepulsion({ nodes, planetRefs, offsets }: {
  nodes: Map<string, SpatialNodeType>;
  planetRefs: Map<string, Group>;
  offsets: Map<string, Vector3>;
}) {
  const PADDING = 0.6;
  const posA = useMemo(() => new Vector3(), []);
  const posB = useMemo(() => new Vector3(), []);
  const dir = useMemo(() => new Vector3(), []);
  const worldPositions = useMemo(() => new Map<string, Vector3>(), []);
  const push = useMemo(() => new Map<string, Vector3>(), []);

  useFrame(() => {
    const ids = Array.from(planetRefs.keys());
    worldPositions.clear();
    ids.forEach((id) => {
      const obj = planetRefs.get(id);
      if (!obj) return;
      const p = new Vector3();
      obj.getWorldPosition(p);
      worldPositions.set(id, p);
    });
    push.clear();
    ids.forEach((id) => push.set(id, new Vector3()));

    for (let i = 0; i < ids.length; i++) {
      const idA = ids[i];
      const nodeA = nodes.get(idA);
      const wpA = worldPositions.get(idA);
      if (!nodeA || !wpA) continue;
      for (let j = i + 1; j < ids.length; j++) {
        const idB = ids[j];
        // Deux planètes reliées par une relation parent/enfant partagent déjà un espacement
        // garanti (cf. orbitRadiusFor) — inutile de leur appliquer une répulsion en plus.
        if (nodeA.parentId === idB || nodes.get(idB)?.parentId === idA) continue;
        const nodeB = nodes.get(idB);
        const wpB = worldPositions.get(idB);
        if (!nodeB || !wpB) continue;
        posA.copy(wpA);
        posB.copy(wpB);
        const dist = posA.distanceTo(posB);
        const minDist = planetRadius(nodeA) + planetRadius(nodeB) + PADDING;
        if (dist < minDist && dist > 0.0001) {
          const overlap = minDist - dist;
          dir.copy(posA).sub(posB).normalize();
          push.get(idA)!.addScaledVector(dir, overlap * 0.5);
          push.get(idB)!.addScaledVector(dir, -overlap * 0.5);
        }
      }
    }

    ids.forEach((id) => {
      const target = push.get(id)!;
      const current = offsets.get(id) ?? new Vector3();
      current.lerp(target, 0.15);
      offsets.set(id, current);
    });
  });

  return null;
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
      <RoundedBox args={[plateWidth, plateHeight, 0.03]} radius={0.08} smoothness={3} position={[0, 0, -0.02]}>
        <meshBasicMaterial color="#0a0e17" transparent opacity={0.8} />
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
        outlineColor="#0a0e17"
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
