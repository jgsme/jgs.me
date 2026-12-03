import React from "react";
import { useData } from "vike-react/useData";
import type data from "./+data";
import { AdventGrid } from "./components/AdventGrid";
import { AdventScene } from "./components/AdventScene";

type Data = Awaited<ReturnType<typeof data>>;

// 素の暦を SSR で出し、描ける端末ではその上に WebGPU のシーンを重ねる。
const Page = () => {
  const d = useData<Data>();
  return (
    <AdventScene year={d.year} lead={d.lead} days={d.days}>
      <AdventGrid year={d.year} lead={d.lead} days={d.days} />
    </AdventScene>
  );
};

export default Page;
