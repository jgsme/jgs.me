import React from "react";
import { useData } from "vike-react/useData";
import type data from "./+data";
import { AdventGrid } from "./components/AdventGrid";

type Data = Awaited<ReturnType<typeof data>>;

const Page = () => {
  const d = useData<Data>();
  return <AdventGrid year={d.year} lead={d.lead} days={d.days} />;
};

export default Page;
