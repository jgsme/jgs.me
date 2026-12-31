import type { Block, Node } from "@progfay/scrapbox-parser";

// 装飾・引用・番号付きの行の中の画像も描かれるので、子の node まで降りる。
function srcsOf(nodes: readonly Node[]): string[] {
  return nodes.flatMap((node) => {
    if (node.type === "image" || node.type === "strongImage") return [node.src];
    return "nodes" in node ? srcsOf(node.nodes) : [];
  });
}

// 本文中の画像の URL を、出てくる順に重複なしで集める。
// 表のセルは parser が画像を解釈しないので見ない。
export function collectImageUrls(blocks: Block[]): string[] {
  return [
    ...new Set(
      blocks.flatMap((block) =>
        block.type === "line" ? srcsOf(block.nodes) : [],
      ),
    ),
  ];
}
