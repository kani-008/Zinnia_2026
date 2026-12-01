import React from "react";
export const Card = ({ variant = "DEFAULT", children, className = "", ...props }) => {
	return <div className={`bento-card p-6 ${className}`} {...props}>
      {children}
    </div>;
};
