export default function ManuMessageText({text}:{text:string}) {
  return <>{text.split(/(\*\*[^*\r\n]+\*\*)/g).map((part,index)=>
    index%2===1?<strong key={index}>{part.slice(2,-2)}</strong>:part)}</>;
}
