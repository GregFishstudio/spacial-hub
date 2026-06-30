export interface SpatialNode {
  id: string;
  title: string;
  type: 'folder' | 'file' | 'machine';
  parentId: string | null;
  childrenIds: string[];
  position: [number, number, number];
  depth: number;
}
