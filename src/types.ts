export type NodeKind = 'folder' | 'file' | 'machine' | 'image';

export interface SpatialNode {
  id: string;
  title: string;
  type: NodeKind;
  parentId: string | null;
  childrenIds: string[];
  /** Profondeur dans l'arborescence — racine = 0. Recalculée après chaque chargement. */
  depth: number;
  thumbnailUrl?: string;
  /** Taille en octets — fichier lui-même, ou somme récursive pour un dossier */
  size?: number;
  /** Timestamp (ms) — fichiers uniquement, absent pour les dossiers */
  lastModified?: number;
  /** Nombre de fichiers descendants — dossiers uniquement */
  fileCount?: number;
  /** Handle FS réel — permet la lecture différée (aperçu, ouverture) ; absent en mode démo */
  handle?: FileSystemFileHandle;
}
