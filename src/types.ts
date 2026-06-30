export type NodeKind = 'folder' | 'file' | 'machine' | 'image';

export interface SpatialNode {
  id: string;
  title: string;
  type: NodeKind;
  parentId: string | null;
  childrenIds: string[];
  position: [number, number, number];
  depth: number;
  thumbnailUrl?: string;
}

export type LayoutMode = 'galaxy' | 'grid' | 'sphere';
